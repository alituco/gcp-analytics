import { expect, test } from "@playwright/test";
import type { SalesReport } from "../../src/features/mooyahSales/report";

const businessDate = "2026-12-09";
const stores = [
  { id: 21, storeKey: "901", name: "Preview North" },
  { id: 34, storeKey: "902", name: "Preview South" },
];
const modules = ["daily-sales", "weekly-sales", "hourly-sales"];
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
        stores,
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
      return route.fulfill({ json: report });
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
      await page
        .getByRole("option", { name: /Preview South/ })
        .first()
        .waitFor({ state: "attached" });
    }
    if (grain === "weekly")
      await expect(
        page.getByText("Total Weekly Sales", { exact: true }),
      ).toBeVisible();
    if (grain === "hourly") {
      await expect(
        page.getByRole("heading", { name: "Sales by hour", exact: true }),
      ).toBeVisible();
      await page
        .getByLabel("Store", { exact: true })
        .selectOption("mooyah|902");
      await expect
        .poll(() =>
          requests.some((url) => url.searchParams.get("storeId") === "34"),
        )
        .toBe(true);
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
