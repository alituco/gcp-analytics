import { test, expect, login } from "./fixtures";

const valley = "Preview Valley Restaurants";
const lake = "Preview Lake Restaurants";

test("Weekly-only account enters its authorized dashboard directly", async ({
  page,
}) => {
  await login(page, "weeklyonly");
  await expect(page).toHaveURL(/\/app\/analytics$/);
  await expect(
    page.getByRole("link", { name: /Weekly Sales/ }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Daily Sales", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("link", { name: /Weekly Sales/ }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Business or workspace")).toHaveCount(0);
});

test("an active account with no remaining grants has a stable no-access dashboard", async ({
  page,
}) => {
  await login(page, "noaccess");
  await expect(
    page.getByText("No analytics pages are available for your account."),
  ).toBeVisible();
  await page.goto("/app/choose-context");
  await expect(page).toHaveURL(/\/app\/analytics$/);
  await expect(
    page.getByText("No analytics pages are available for your account."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Manage team", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
});

test("owner of one business and viewer of another combines reports but can manage only its own team", async ({
  page,
}) => {
  await login(page, "owner");
  const data = await page.evaluate(async () => {
    const user = (await (await fetch("/api/auth/me")).json()).user;
    const other = user.access.contexts.find(
      (c: { label: string }) => c.label === "Preview Lake Restaurants",
    );
    const denied = await fetch(
      `/api/access/organizations/${other.key.slice(13)}/team`,
    );
    const stores = (
      await (
        await fetch("/api/stores?brand=rusty_taco&accessModule=daily-sales")
      ).json()
    ).stores;
    return {
      organizations: user.access.managementOrganizations,
      otherStatus: denied.status,
      stores: stores
        .map((store: { store_key: string }) => store.store_key)
        .sort(),
    };
  });
  expect(
    data.organizations.map((organization: { label: string; role: string }) => [
      organization.label,
      organization.role,
    ]),
  ).toEqual([[valley, "owner"]]);
  expect(data.stores).toEqual(["9001", "9002", "9003"]);
  expect(data.otherStatus).toBe(403);
  await page.goto("/app/team");
  await expect(
    page.getByRole("heading", { name: "Your team", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Franchisee", { exact: true })).toHaveCount(0);
  await expect(page.getByText(valley, { exact: true }).first()).toBeVisible();
});

test("team business selector applies the manager's role for each target", async ({
  page,
}) => {
  await login(page, "manager");
  await page.goto("/app/team");
  const business = page.getByLabel("Franchisee", { exact: true });
  await expect(business.locator("option")).toHaveCount(2);
  await business.selectOption({ label: valley });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invitation = page.getByRole("dialog", {
    name: "Invite someone",
    exact: true,
  });
  const roles = invitation.getByRole("group", { name: "Role", exact: true });
  await expect(roles.locator("button strong")).toHaveText(["Viewer"]);
  await invitation.getByRole("button", { name: "Cancel", exact: true }).click();
  await business.selectOption({ label: lake });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(roles.locator("button strong")).toHaveText(["Admin", "Viewer"]);
  await invitation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByLabel("Business or workspace")).toHaveCount(0);
});

test("corporate reporting changes authorized brands while DBAC stays independently available", async ({
  page,
}, info) => {
  await login(page, "corporate");
  const brands = page.getByRole("tablist", { name: "Filter by brand" });
  await expect(brands.getByRole("tab")).toHaveCount(3);
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  const home = page.locator(".analytics-home");
  await expect(home.getByRole("link", { name: /Shopify Sales/ })).toBeVisible();
  await expect(
    home.getByRole("link", { name: /ezCater Connection/ }),
  ).toHaveCount(0);
  await expect(
    home.getByRole("link", { name: /Plum Ingestion Settings/ }),
  ).toHaveCount(0);
  const goBrand = async (value: string) => {
    const name = value === "rusty_taco" ? /^Rusty Taco\b/ : /^Dunn Brothers\b/;
    const tab = brands.getByRole("tab", { name });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(new RegExp(`[?&]brand=${value}(?:&|$)`));
    await expect(
      page.getByRole("heading", {
        name: "Everything you measure, in one place.",
      }),
    ).toBeVisible();
  };
  await goBrand("dunn_brothers");
  await expect(home.getByRole("link", { name: /Shopify Sales/ })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Hot\s*\/\s*Cold/ }).first(),
  ).toBeVisible();
  await goBrand("rusty_taco");
  await expect(home.getByRole("link", { name: /Shopify Sales/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Hot\s*\/\s*Cold/ })).toHaveCount(
    0,
  );
  const access = await page.evaluate(
    async () => (await (await fetch("/api/auth/me")).json()).user.access,
  );
  expect(access.effectiveModulesByBrand.dbac).toContain("dbac-sales");
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => document.fonts.ready);
    const measure = () =>
      page.evaluate(() => {
        const heading = document
          .querySelector(".analytics-home h1")!
          .getBoundingClientRect();
        const card = document
          .querySelector(".analytics-home-card")!
          .getBoundingClientRect();
        const sidebar = document
          .querySelector(".app-sidebar")!
          .getBoundingClientRect();
        return {
          headingLeft: heading.left,
          cardLeft: card.left,
          sidebarRight: sidebar.right,
          sidebarLeft: sidebar.left,
        };
      });
    await expect
      .poll(async () => {
        const rect = await measure();
        return (
          rect.sidebarLeft === 0 &&
          rect.sidebarRight >= 200 &&
          rect.headingLeft >= rect.sidebarRight &&
          rect.cardLeft >= rect.sidebarRight
        );
      })
      .toBe(true);
    await info.attach(`analytics-layout-${width}`, {
      body: JSON.stringify(await measure()),
      contentType: "application/json",
    });
    await page.screenshot({
      path: info.outputPath(`corporate-authorized-brand-${width}.png`),
      animations: "disabled",
      fullPage: false,
    });
  }
  await home.getByRole("link", { name: /Shopify Sales/ }).click();
  await expect(
    page.getByRole("heading", { name: "Shopify Sales", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  const productBrand = page.getByRole("combobox", {
    name: "Brand",
    exact: true,
  });
  await expect(productBrand).toHaveValue("dunn_brothers");
  await expect(productBrand).toBeDisabled();
});

test("mixed report grants keep Daily on Rusty and Weekly on Dunn without forbidden brand requests", async ({
  page,
}) => {
  await login(page, "mixedbrands");
  const goBrand = async (value: string) => {
    if (new URL(page.url()).pathname === "/app/analytics") {
      const name =
        value === "rusty_taco" ? /^Rusty Taco\b/ : /^Dunn Brothers\b/;
      const tab = page
        .getByRole("tablist", { name: "Filter by brand" })
        .getByRole("tab", { name });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(page).toHaveURL(new RegExp(`[?&]brand=${value}(?:&|$)`));
      return;
    }
    // Switch modules through Analytics Home; module filters remain local.
    await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
    await page.goto("/app/analytics");
    const tab = page
      .getByRole("tablist", { name: "Filter by brand" })
      .getByRole("tab", {
        name: value === "rusty_taco" ? /^Rusty Taco\b/ : /^Dunn Brothers\b/,
      });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  };
  await goBrand("rusty_taco");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      requests.push(request.url());
  });
  const permitted = await page.request.get(
    "/api/stores?brand=rusty_taco&accessModule=daily-sales",
  );
  expect(permitted.status()).toBe(200);
  const permittedStores = (await permitted.json()).stores;
  expect(
    permittedStores.map((store: { store_key: string }) => store.store_key),
  ).toEqual(["9001"]);
  const stores = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/stores" &&
      url.searchParams.get("accessModule") === "daily-sales"
    );
  });
  await page.goto("/app/analytics/daily-sales");
  await expect(
    page.getByRole("heading", { name: "Main Dashboard", exact: true }),
  ).toBeVisible();
  const storeResponse = await stores;
  expect(storeResponse.status()).toBe(200);
  expect(Object.fromEntries(new URL(storeResponse.url()).searchParams)).toEqual(
    {
      brand: "rusty_taco",
      accessModule: "daily-sales",
      rustyPlumChecklistOnly: "true",
    },
  );
  const selectedStores = (await storeResponse.json()).stores;
  expect(selectedStores.map((store: { id: number }) => store.id)).toEqual(
    permittedStores.map((store: { id: number }) => store.id),
  );
  expect(
    selectedStores.map(
      (store: {
        brand_key: string;
        store_key: string;
        display_name: string;
      }) => [store.brand_key, store.store_key, store.display_name],
    ),
  ).toEqual([["rusty_taco", "9001", "Preview Valley Central"]]);
  const picker = page.locator(".daily-sales-header__store-select");
  await expect(picker).toBeEnabled();
  await expect(picker.locator("option")).toHaveText([
    "All Stores",
    "Preview Valley Central (9001)",
  ]);
  await picker.selectOption("9001");
  await expect(picker).toHaveValue("9001");
  await expect(page.locator(".daily-sales-header__brand-select")).toHaveCount(
    0,
  );
  expect(requests.filter((url) => url.includes("brand=dunn_brothers"))).toEqual(
    [],
  );
  await goBrand("dunn_brothers");
  await expect(
    page.getByRole("link", { name: /Weekly Sales/ }).first(),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /Daily Sales/ })).toHaveCount(0);
  await page.goto("/app/analytics/weekly-sales?brand=rusty_taco");
  await expect(
    page.getByRole("heading", { name: "Weekly Sales Tracker", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Brand", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  const scoped = await page.evaluate(
    async () =>
      (
        await (
          await fetch(
            "/api/stores?brand=dunn_brothers&accessModule=weekly-sales",
          )
        ).json()
      ).stores,
  );
  expect(
    scoped.map((store: { brand_key: string; store_key: string }) => [
      store.brand_key,
      store.store_key,
    ]),
  ).toEqual([["dunn_brothers", "9001"]]);
});
