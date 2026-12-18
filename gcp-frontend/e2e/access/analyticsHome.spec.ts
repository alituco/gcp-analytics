import { test, expect, login } from "./fixtures";

test("a single-brand viewer sees only its permitted report without brand or admin controls", async ({
  page,
}, info) => {
  await login(page, "viewer");
  const home = page.locator(".analytics-home");
  await expect(
    home.getByRole("heading", {
      name: "Everything you measure, in one place.",
    }),
  ).toBeVisible();
  await expect(home.locator("a.analytics-home-card")).toHaveCount(1);
  await expect(
    home.getByRole("link", { name: /Daily Sales Dashboard/ }),
  ).toBeVisible();
  await expect(home.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  await expect(
    home
      .locator("header")
      .getByText(/Rusty Taco/)
      .first(),
  ).toBeVisible();
  await expect(home.getByRole("heading", { name: "Admin tools" })).toHaveCount(
    0,
  );
  await expect(home.getByText("In development", { exact: true })).toHaveCount(
    0,
  );
  await expect(home.getByRole("link", { name: /Shopify Sales/ })).toHaveCount(
    0,
  );

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await expect(
      home.getByRole("link", { name: /Daily Sales Dashboard/ }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`viewer-analytics-home-${width}.png`),
      animations: "disabled",
      fullPage: true,
    });
  }
});

test("brand tabs combine authorized reports and filter in place without reloading the page", async ({
  page,
}, info) => {
  await login(page, "mixedbrands");
  const home = page.locator(".analytics-home");
  const brands = home.getByRole("tablist", { name: "Filter by brand" });
  const both = brands.getByRole("tab", { name: /^Both\b/ });
  const rusty = brands.getByRole("tab", { name: /^Rusty Taco\b/ });
  const dunn = brands.getByRole("tab", { name: /^Dunn Brothers\b/ });
  const daily = home.getByRole("link", { name: /Daily Sales Dashboard/ });
  const weekly = home.getByRole("link", { name: /Weekly Sales Tracker/ });
  await expect(both).toHaveAttribute("aria-selected", "true");
  await expect(both).toHaveText(/2\s*$/);
  await expect(rusty).toHaveText(/1\s*$/);
  await expect(dunn).toHaveText(/1\s*$/);
  await expect(home.locator("a.analytics-home-card")).toHaveCount(2);
  await expect(daily).toBeVisible();
  await expect(weekly).toBeVisible();
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);

  const documentRequests: string[] = [];
  const recordDocuments = (request: import("@playwright/test").Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documentRequests.push(request.url());
    }
  };
  page.on("request", recordDocuments);
  await page.evaluate(() => {
    const state = window as typeof window & {
      analyticsHomeDocument?: string;
      analyticsHomeLoadingFlashes?: number;
    };
    state.analyticsHomeDocument = "preserve-this-document";
    state.analyticsHomeLoadingFlashes = 0;
    new MutationObserver(() => {
      if (
        document.querySelector(
          '[role="status"][aria-label="Loading analytics"]',
        )
      ) {
        state.analyticsHomeLoadingFlashes! += 1;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });

  await rusty.click();
  await expect(rusty).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/app\/analytics\?brand=rusty_taco$/);
  await expect(daily).toBeVisible();
  await expect(weekly).toHaveCount(0);
  await expect(daily).toHaveAttribute("href", "/app/analytics/daily-sales");

  await dunn.click();
  await expect(dunn).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/app\/analytics\?brand=dunn_brothers$/);
  await expect(daily).toHaveCount(0);
  await expect(weekly).toBeVisible();
  await expect(weekly).toHaveAttribute("href", "/app/analytics/weekly-sales");

  await both.click();
  await expect(both).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/app\/analytics$/);
  await expect(home.locator("a.analytics-home-card")).toHaveCount(2);
  expect(documentRequests).toEqual([]);
  expect(
    await page.evaluate(() => {
      const state = window as typeof window & {
        analyticsHomeDocument?: string;
        analyticsHomeLoadingFlashes?: number;
      };
      return [state.analyticsHomeDocument, state.analyticsHomeLoadingFlashes];
    }),
  ).toEqual(["preserve-this-document", 0]);
  page.off("request", recordDocuments);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await expect(both).toBeVisible();
  await expect(rusty).toBeVisible();
  await expect(dunn).toBeVisible();
  await page.screenshot({
    path: info.outputPath("mixed-brands-analytics-home-mobile.png"),
    animations: "disabled",
    fullPage: true,
  });

  await dunn.click();
  await weekly.click();
  await expect(page).toHaveURL(/\/app\/analytics\/weekly-sales$/);
  await expect(
    page.getByRole("heading", { name: "Weekly Sales Tracker", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("dashboard-access-brand:account"),
    ),
  ).toBe("dunn_brothers");
});

test("platform home separates reports and administration in the scoped design", async ({
  page,
}, info) => {
  await login(page, "franchiseeplatform");
  const home = page.locator(".analytics-home");
  await expect(
    home.getByRole("heading", { name: "Reports", exact: true }),
  ).toBeVisible();
  await expect(
    home.getByRole("heading", { name: "Admin tools", exact: true }),
  ).toBeVisible();
  await expect(
    home.getByRole("link", { name: /ezCater Connection/ }),
  ).toBeVisible();
  await expect(
    home
      .getByRole("region", { name: "Reports", exact: true })
      .getByRole("link", { name: /Daily Sales Dashboard/ }),
  ).toBeVisible();
  await expect(
    home
      .getByRole("region", { name: "Admin tools", exact: true })
      .getByRole("link", { name: /ezCater Connection/ }),
  ).toBeVisible();
  await expect(
    home
      .getByRole("region", { name: "Admin tools", exact: true })
      .getByRole("link", { name: /Daily Reports/ }),
  ).toBeVisible();
  await expect(
    home
      .getByRole("region", { name: "Reports", exact: true })
      .getByRole("link", { name: /Daily Reports/ }),
  ).toHaveCount(0);
  const plum = home
    .getByRole("region", { name: "Admin tools", exact: true })
    .getByRole("link", { name: /Plum Ingestion Settings/ });
  await expect(plum).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath(`platform-analytics-home-${width}.png`),
      animations: "disabled",
      fullPage: true,
    });
  }
  const brands = home.getByRole("tablist", { name: "Filter by brand" });
  await expect(brands.getByRole("tab", { name: /^MOOYAH\b/ })).toBeVisible();
  await brands.getByRole("tab", { name: /^Dunn Brothers\b/ }).click();
  await brands.getByRole("tab", { name: /^All brands\b/ }).click();
  await expect(page).toHaveURL(/\/app\/analytics$/);
  await home.getByRole("link", { name: /Daily Sales Dashboard/ }).click();
  await expect(page).toHaveURL(/\/app\/analytics\/daily-sales$/);
  await expect(page.getByLabel("Reporting brand")).toHaveCount(0);
  await expect(page.locator(".daily-sales-header__brand-select")).toHaveValue(
    "dunn_brothers",
  );
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("dashboard-access-brand:account"),
    ),
  ).toBe("dunn_brothers");
});
