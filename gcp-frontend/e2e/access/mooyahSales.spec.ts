import { expect, test } from "@playwright/test";
import type { SalesReport } from "../../src/features/mooyahSales/report";

const businessDate = "2026-12-09";
const stores = [
  { id: 21, storeKey: "901", name: "Preview North" },
  { id: 34, storeKey: "902", name: "Preview South" },
];
const modules = ["daily-sales", "weekly-sales", "hourly-sales"];

test("an explicitly assigned MOOYAH corporate viewer sees the three sales cards without admin reports or recipes", async ({
  page,
}) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/api/auth/me") return route.fulfill({ json: {} });
    return route.fulfill({
      json: {
        user: {
          id: 1,
          email: "sales-viewer@example.invalid",
          role: "viewer",
          accessProfile: "standard",
          capabilities: ["analytics.read"],
          accessibleBrands: ["mooyah"],
          access: {
            version: 2,
            contexts: [
              {
                kind: "staff",
                key: "staff",
                role: "corporate_viewer",
                label: "Corporate reporting",
              },
            ],
            selectedContext: "account",
            effectiveModulesByBrand: { mooyah: modules },
            canManagePlatform: false,
            canManageTeam: false,
            managementOrganizations: [],
          },
        },
      },
    });
  });
  await page.goto("/app/analytics");
  const home = page.locator(".analytics-home");
  await expect(home.locator("a.analytics-home-card")).toHaveCount(3);
  for (const moduleId of modules)
    await expect(
      home.locator(`a[href*="/analytics/${moduleId}"]`),
    ).toBeVisible();
  await expect(
    home.getByText(/Daily Reports|Recipes|Admin tools|No analytics pages/i),
  ).toHaveCount(0);
  for (const path of ["daily-reports", "reciprofity-recipes"]) {
    await page.goto(`/app/analytics/${path}?brand=mooyah`);
    await expect(page).toHaveURL(/\/app\/analytics\/?(?:\?.*)?$/);
    await expect(home.locator("a.analytics-home-card")).toHaveCount(3);
  }
});

test("platform administrators can save MOOYAH store inclusion and comp independently", async ({
  page,
}) => {
  const first = {
    storeIdNum: 901,
    storeKey: "901",
    displayName: "Preview North",
    comp: true,
    included: true,
  };
  const second = {
    storeIdNum: 902,
    storeKey: "902",
    displayName: "Preview South",
    comp: false,
    included: true,
  };
  const saves: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me")
      return route.fulfill({
        json: {
          user: {
            id: 1,
            email: "admin@example.invalid",
            role: "admin",
            accessProfile: "standard",
            capabilities: ["mooyah.plum.admin"],
            accessibleBrands: ["mooyah"],
            access: {
              version: 2,
              contexts: [],
              selectedContext: "account",
              effectiveModulesByBrand: { mooyah: ["daily-reports"] },
              canManagePlatform: true,
              canManageTeam: true,
              managementOrganizations: [],
            },
          },
        },
      });
    if (path !== "/api/mooyah/plum/store-comp")
      return route.fulfill({ json: {} });
    if (route.request().method() === "PUT") {
      const updates = route.request().postDataJSON();
      saves.push(updates);
      for (const { storeIdNum, ...change } of updates.stores) {
        Object.assign(storeIdNum === first.storeIdNum ? first : second, change);
      }
    }
    return route.fulfill({ json: { stores: [first, second] } });
  });
  await page.goto("/app/analytics/daily-reports?brand=mooyah");
  await expect(
    page.getByRole("heading", { name: "Daily Reports" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "MOOYAH", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const north = page.getByLabel("Preview North #901 comp classification");
  const south = page.getByLabel("Preview South #902 comp classification");
  await expect(north).toBeChecked();
  await expect(south).not.toBeChecked();
  await north.uncheck();
  const includeSouth = page.getByLabel("Include store 902");
  await includeSouth.uncheck();
  await page.getByRole("button", { name: "Save Settings" }).click();
  await expect(page.getByText("Store checklist saved.")).toBeVisible();
  expect(saves).toEqual([
    {
      stores: [
        { storeIdNum: 901, comp: false },
        { storeIdNum: 902, included: false },
      ],
    },
  ]);
  await page.reload();
  await expect(north).toBeVisible();
  await expect(north).not.toBeChecked();
  await expect(includeSouth).not.toBeChecked();
  await includeSouth.check();
  await page.getByRole("button", { name: "Save Settings" }).click();
  await expect(page.getByText("Store checklist saved.")).toBeVisible();
  await page.reload();
  await expect(includeSouth).toBeChecked();
});

for (const [grain, title] of [
  ["daily", "Main Dashboard"],
  ["weekly", "Weekly Sales Tracker"],
  ["hourly", "Hourly Sales"],
]) {
  test(`MOOYAH ${title} uses the regular report page and scoped filters`, async ({
    page,
  }) => {
    const requests: URL[] = [];
    const errors: string[] = [];
    if (grain === "hourly" || grain === "daily")
      await page.clock.setFixedTime(new Date("2026-12-10T18:00:00Z"));
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      if (url.pathname === "/api/auth/me")
        return route.fulfill({
          json: {
            user: {
              id: 1,
              email: "operator@example.invalid",
              role: "viewer",
              accessProfile: "standard",
              capabilities: [],
              accessibleBrands: ["mooyah", "dunn_brothers"],
              access: {
                version: 2,
                contexts: [],
                selectedContext: "account",
                effectiveModulesByBrand: {
                  mooyah: modules,
                  dunn_brothers: modules,
                },
                canManagePlatform: false,
                canManageTeam: true,
                managementOrganizations: [],
              },
            },
          },
        });
      if (url.pathname === "/api/dunn/hourly-sales")
        return route.fulfill({
          json: {
            range: { start: businessDate, end: businessDate, days: 0 },
            current: { hourly: [] },
            last_year: { hourly: [] },
          },
        });
      if (url.pathname === "/api/dunn/weekly-stores")
        return route.fulfill({
          json: {
            brand: "dunn_brothers",
            weekStart: "2026-12-07",
            weekEnd: businessDate,
            stores: [],
          },
        });
      if (url.pathname === "/api/dunn/weekly-summary")
        return route.fulfill({
          json: { asOf: businessDate, weeks: 12, weeklyData: [] },
        });
      if (url.pathname === "/api/dunn/weekly-channel-mix")
        return route.fulfill({ json: { channels: [] } });
      if (url.pathname !== `/api/mooyah/sales/${grain}`)
        return route.fulfill({ json: {} });
      const selected = url.searchParams.get("storeId");
      const day = url.searchParams.get("date") || businessDate;
      const expected = stores
        .filter((s) => !selected || selected === String(s.id))
        .map((s) => ({ storeId: s.id, date: day }));
      const days = expected
        .filter((s) => s.storeId === 21)
        .map((s) => ({
          ...s,
          netCents: 3215,
          grossCents: 3715,
          taxCents: 500,
          checks: 3,
        }));
      const hourly =
        grain === "hourly"
          ? days.flatMap((d) =>
              Array.from({ length: 24 }, (_, hour) => ({
                ...d,
                hour,
                netCents: hour === 12 ? d.netCents : 0,
                checks: hour === 12 ? 3 : 0,
              })),
            )
          : [];
      const previous = "2025-12-10";
      const hasPeriod = url.searchParams.has("period");
      const report: SalesReport = {
        date: day,
        start: hasPeriod ? "2026-12-07" : day,
        end: day,
        stores:
          grain === "daily"
            ? stores.map((s) => ({ ...s, comp: true }))
            : stores,
        expected,
        days,
        hourly,
        history:
          grain === "hourly"
            ? []
            : [
                {
                  start: day,
                  end: day,
                  expected: expected.length,
                  reported: days.length,
                  netCents: days.length ? 3215 : null,
                  checks: days.length ? 3 : null,
                  priorNetCents: null,
                },
              ],
        comparison:
          grain === "hourly"
            ? null
            : {
                start: previous,
                end: previous,
                expected: expected.map((r) => ({ ...r, date: previous })),
                days: days.map((r) => ({
                  ...r,
                  date: previous,
                  netCents: 3000,
                })),
              },
      };
      if (grain === "daily") {
        return route.fulfill({
          json: {
            ...report,
            fiscal: { YTD: "2026-01-05" },
            horizonComparisons: stores.map(({ id }) => ({
              horizon: "YTD",
              storeId: id,
              netCents: id === 21 ? 3215 : 0,
              checks: id === 21 ? 3 : 0,
              matchedNetCents: id === 21 ? 2000 : 0,
              priorNetCents: id === 21 ? 2500 : 0,
              coverage: {
                storeCount: 1,
                eligibleDays: 3,
                matchedDays: id === 21 ? 2 : 0,
                excludedDays: 1,
                comparisonStart: "2026-04-06",
              },
            })),
          },
        });
      }
      return route.fulfill({
        json:
          grain === "hourly"
            ? { ...report, fiscal: { PTD: "2026-12-07" } }
            : report,
      });
    });
    await page.goto(`/app/analytics/${grain}-sales?brand=mooyah`);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        requests.some((url) => url.pathname === `/api/mooyah/sales/${grain}`),
      )
      .toBe(true);
    if (grain === "daily") {
      await expect(page.locator(".kpi-card").first()).toContainText("$32.15");
      const compCard = page
        .locator(".kpi-card")
        .filter({ hasText: "Comp Sales" });
      await expect(compCard).toContainText("+7.2%");
      await expect(compCard).toContainText("vs LY · 1/2 matched");
      await page
        .getByRole("option", { name: /Preview South/ })
        .first()
        .waitFor({ state: "attached" });
      const table = page.locator(".time-horizon-grid-table");
      await expect(table).toContainText("-20.0%");
      await expect(table).not.toContainText(/Since|\d+\/\d+|missing|excluded/);
      await page
        .locator(".daily-sales-header__store-select")
        .selectOption("901");
      await expect(compCard).toContainText("vs LY · 1/1 matched");
      await expect(
        table.getByText("Since Apr 6", { exact: true }),
      ).toBeVisible();
      await expect(table).not.toContainText(/\d+\/\d+|missing|excluded/);
      await expect(table).toContainText("-20.0%");
      await expect(
        table.getByRole("cell", { name: "$32", exact: true }),
      ).toBeVisible();
      expect(
        requests.some((url) => url.searchParams.get("lookback") === "371"),
      ).toBe(true);
      await page.setViewportSize({ width: 375, height: 812 });
      await expect(compCard).toBeVisible();
      expect(
        await compCard.evaluate((card) => card.scrollWidth <= card.clientWidth),
      ).toBe(true);
    }
    if (grain === "weekly")
      await expect(
        page.getByText("Total Weekly Sales", { exact: true }),
      ).toBeVisible();
    if (grain === "hourly") {
      const brand = page.getByLabel("Brand", { exact: true });
      const store = page.getByLabel("Store", { exact: true });
      await expect(brand).toHaveValue("mooyah");
      await expect(
        brand.getByRole("option", { name: "Dunn Brothers" }),
      ).toBeAttached();
      await expect(brand.locator("option")).toHaveCount(2);
      await expect(store.locator("option")).toHaveText([
        "All Stores",
        "Preview North (#901)",
        "Preview South (#902)",
      ]);
      const period = page.getByLabel("Period", { exact: true });
      const through = page.getByLabel("Through", { exact: true });
      await expect(period).toHaveValue("PTD");
      await expect(through).toHaveValue("yesterday");
      await expect(
        page.getByRole("heading", { name: "Sales by hour", exact: true }),
      ).toBeVisible();
      await store.selectOption("902");
      await expect
        .poll(() =>
          requests.some((url) => url.searchParams.get("storeId") === "34"),
        )
        .toBe(true);
      await through.selectOption("custom");
      const asOf = page.getByLabel("As of date", { exact: true });
      await expect(asOf).toHaveValue(businessDate);
      await asOf.fill("2026-12-08");
      await expect(asOf).toHaveValue("2026-12-08");
      await period.selectOption("DAY");
      const salesDate = page.getByLabel("Sales date", { exact: true });
      await expect(salesDate).toHaveValue("2026-12-08");
      await salesDate.fill("2026-12-06");
      await expect(salesDate).toHaveValue("2026-12-06");
      await expect
        .poll(() =>
          requests.some(
            (url) =>
              url.pathname === "/api/mooyah/sales/hourly" &&
              url.searchParams.get("date") === "2026-12-06" &&
              url.searchParams.get("storeId") === "34" &&
              url.searchParams.get("lookback") === "1",
          ),
        )
        .toBe(true);
      await brand.selectOption("dunn_brothers");
      await expect(brand).toHaveValue("dunn_brothers");
      await expect(store).toHaveValue("ALL");
      await expect(store.locator("option")).toHaveText(["All Stores"]);
      await expect
        .poll(() =>
          requests.some(
            (url) =>
              url.pathname === "/api/dunn/hourly-sales" &&
              url.searchParams.get("store") === "ALL",
          ),
        )
        .toBe(true);
      await brand.selectOption("mooyah");
      await expect(
        store.getByRole("option", { name: /Preview North/ }),
      ).toBeAttached();
      await expect(store).toHaveValue("ALL");
    }
    expect(errors).toEqual([]);
  });
}

test("requesting MOOYAH in the URL still requires that report's brand grant", async ({
  page,
}) => {
  let mooyahReads = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/mooyah/sales/")) mooyahReads++;
    if (path !== "/api/auth/me") return route.fulfill({ json: {} });
    return route.fulfill({
      json: {
        user: {
          id: 17,
          email: "dunn-only@example.invalid",
          role: "viewer",
          capabilities: [],
          accessProfile: "standard",
          accessibleBrands: ["dunn_brothers", "mooyah"],
          access: {
            version: 2,
            contexts: [],
            selectedContext: "account",
            effectiveModulesByBrand: {
              dunn_brothers: ["daily-sales"],
              mooyah: ["weekly-sales"],
            },
            canManagePlatform: false,
            canManageTeam: false,
            managementOrganizations: [],
          },
        },
      },
    });
  });
  await page.goto("/app/analytics/daily-sales?brand=mooyah");
  await expect(page).toHaveURL(/\/app\/analytics\/?$/);
  expect(mooyahReads).toBe(0);
});
