import { test, expect, login } from "./fixtures";

// UI-only report fixtures: sign-in, current access, contexts, and module guards
// remain real. Only these named reporting data endpoints are intercepted.
test("corporate PDF controls use selected stores without scheduling or recipient administration [report fixtures]", async ({
  page,
}, info) => {
  await page.route(/\/api\/(rusty|dunn)\/plum\/report-options$/, (route) =>
    route.fulfill({
      json: {
        stores: [{ storeIdNum: 9001, displayName: "Synthetic report store" }],
        reportTypes: ["sales", "traffic", "wtd-summary", "daily-comparison"],
      },
    }),
  );
  await login(page, "corporate", "Corporate reporting");
  await page.goto("/app/analytics/daily-reports");
  await expect(
    page.getByRole("heading", { name: "Daily Reports", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Preview PDF", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Download PDF", exact: true }),
  ).toBeEnabled();
  await page.getByLabel("All accessible stores", { exact: true }).uncheck();
  await expect(
    page.getByRole("button", { name: "Download PDF", exact: true }),
  ).toBeDisabled();
  await page
    .getByLabel("Report brand", { exact: true })
    .selectOption("dunn_brothers");
  await expect(
    page.getByLabel("Synthetic report store", { exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", {
      name: /schedule|recipient|send email|settings|run job/i,
    }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("corporate-pdf-controls.png"),
    fullPage: true,
  });
});

test("corporate item groups are viewable and exportable without group editing [report fixtures]", async ({
  page,
}, info) => {
  await page.route(/\/api\/dunn\/item-sales\/bootstrap$/, (route) =>
    route.fulfill({
      json: {
        availableThrough: "2026-11-10",
        stores: [{ id: 9001, name: "Synthetic report store" }],
        groups: [
          {
            id: 81,
            name: "Synthetic coffee group",
            version: 3,
            items: [
              {
                itemId: "coffee-1",
                itemName: "Synthetic coffee",
                buttonNames: [],
              },
            ],
            defaultStoreIds: [9001],
            createdAt: "2026-11-01",
            updatedAt: "2026-11-01",
            createdByEmail: "fixture@access-preview.example.invalid",
            updatedByEmail: "fixture@access-preview.example.invalid",
            archivedAt: null,
          },
        ],
      },
    }),
  );
  await login(page, "corporate", "Corporate reporting");
  const navigation = page.waitForEvent(
    "framenavigated",
    (frame) => frame === page.mainFrame(),
  );
  await page.getByLabel("Reporting brand").selectOption("dunn_brothers");
  await navigation;
  await page.goto("/app/analytics/item-sales");
  await expect(
    page.getByRole("heading", { name: "Item Sales", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Saved group", { exact: true }).selectOption("81");
  await expect(
    page.getByRole("cell", { name: "Synthetic coffee", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", {
      name: /create|save|edit|archive|delete|audit/i,
    }),
  ).toHaveCount(0);
  await page.getByLabel("All accessible stores", { exact: true }).uncheck();
  await expect(
    page.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeDisabled();
  await page.screenshot({
    path: info.outputPath("corporate-item-groups.png"),
    fullPage: true,
  });
});

test("corporate recipes retain drill-down but omit tag editing [report fixtures]", async ({
  page,
}, info) => {
  const recipe = {
    recipeId: "81",
    name: "Synthetic latte recipe",
    recipeType: "recipe",
    category: "Coffee",
    tags: ["current"],
    sellsForAmount: 5,
    yieldCostAmount: 1,
    portionCostAmount: 1,
    marginFraction: 0.8,
    pluCode: "81",
    componentCount: 0,
    components: [],
    priceHistory: [],
  };
  await page.route(/\/api\/dunn\/reciprofity\/recipes$/, (route) =>
    route.fulfill({
      json: { brandKey: "dunn_brothers", total: 1, recipes: [recipe] },
    }),
  );
  await page.route(/\/api\/dunn\/reciprofity\/recipes\/81$/, (route) =>
    route.fulfill({ json: { brandKey: "dunn_brothers", recipe } }),
  );
  await login(page, "corporate", "Corporate reporting");
  await page.goto("/app/analytics/reciprofity-recipes");
  await expect(
    page.getByRole("heading", { name: "Recipe list", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Synthetic latte recipe", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Synthetic latte recipe", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /edit tags|save tags|delete|sync/i }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("corporate-recipe-detail.png"),
    fullPage: true,
  });
});

test("corporate royalty reports omit accounting export administration [report fixtures]", async ({
  page,
}, info) => {
  await page.route(/\/api\/rusty\/royalty\?/, (route) =>
    route.fulfill({
      json: {
        brand: "rusty_taco",
        period: "wtd",
        asOf: "2026-11-10",
        start: "2026-11-09",
        end: "2026-11-10",
        royaltyRate: 0.05,
        adFundRate: 0.02,
        stores: [],
        totals: {
          netSales: 0,
          netSalesLY: 0,
          yoyPct: 0,
          royalty: 0,
          royaltyLY: 0,
          adFund: 0,
          adFundLY: 0,
          total: 0,
          totalLY: 0,
          storeCount: 0,
        },
      },
    }),
  );
  await login(page, "corporate", "Corporate reporting");
  await page.goto("/app/analytics/royalty");
  await expect(
    page.getByText("No royalty data available", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /options|export csv|save|upload/i }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("corporate-royalty.png"),
    fullPage: true,
  });
});

test("corporate ezCater overview has report filters without connection administration [report fixtures]", async ({
  page,
}, info) => {
  await page.route(
    /\/api\/catering\/(rusty_taco|dunn_brothers)\/overview\?/,
    (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        json: {
          brand: url.pathname.split("/")[3],
          start: url.searchParams.get("start"),
          end: url.searchParams.get("end"),
          updatedAt: null,
          weeks: [],
          stores: [],
          availableStores: [],
          totals: {
            orders: 0,
            payments: 0,
            sales: 0,
            netEarnings: 0,
            cashPaid: 0,
            fees: 0,
            advertising: 0,
            unexplained: 0,
            breakdown: [],
          },
        },
      });
    },
  );
  await login(page, "corporate", "Corporate reporting");
  await page.goto("/app/analytics/ezcater-overview");
  await expect(
    page.getByRole("heading", { name: "ezCater overview", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /connect|sync|save|upload|send|settings/i,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "ezCater Connection", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("corporate-ezcater.png"),
    fullPage: true,
  });
});

for (const report of [
  {
    path: "cogs-items",
    heading: "COGS Item Pricing",
    forbidden: /Athena Scheduler|Save schedule|Start sync/i,
  },
  {
    path: "rusty-plum-labor-report",
    heading: "Rusty Taco Labor",
    forbidden: /save schedule|recipient|send email|ingestion settings/i,
  },
]) {
  test(`corporate ${report.path} omits operational administration [report fixtures]`, async ({
    page,
  }, info) => {
    await page.route(/\/api\/rusty_taco\/cogs\/store-items\?/, (route) =>
      route.fulfill({
        json: {
          rows: [],
          brandKey: "rusty_taco",
          startDate: "2026-11-01",
          endDate: "2026-11-10",
          sourceSystem: "altametrics",
        },
      }),
    );
    await page.route(
      /\/api\/rusty\/plum\/(daily-labor-report|labor-trends)$/,
      (route) =>
        route.fulfill({
          json: {
            busiDate: "2026-11-10",
            stores: [],
            asOf: "2026-11-10",
            startDate: "2026-05-10",
            windowDays: 180,
            generatedAt: "2026-11-11T00:00:00Z",
          },
        }),
    );
    await login(page, "corporate", "Corporate reporting");
    await page.goto(`/app/analytics/${report.path}`);
    await expect(
      page.getByRole("heading", { name: report.heading, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: report.forbidden }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Plum Ingestion|Access administration/i }),
    ).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath(`corporate-${report.path}.png`),
      fullPage: true,
    });
  });
}
