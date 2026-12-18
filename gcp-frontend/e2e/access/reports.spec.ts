import { test, expect, login } from "./fixtures";

for (const account of ["corporate", "elizabeth", "viewer"] as const) {
  test(`${account} cannot discover Daily Reports or open saved report links`, async ({
    page,
  }) => {
    await login(page, account);
    const cards = page.getByRole("link", { name: /Daily Reports/ });
    await expect(
      page.getByRole("heading", { name: "Reports", exact: true }),
    ).toBeVisible();
    await expect(cards).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Daily Sales Dashboard/ }),
    ).toBeVisible();
    const calls: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        /^\/api\/(?:reports\/daily-flash|(?:rusty|dunn|mooyah)\/plum\/(?:report-|settings|store-comp|runs|daily-.*-pdf))/.test(
          path,
        )
      )
        calls.push(path);
    });
    for (const path of [
      "daily-reports",
      "daily-reports?brand=mooyah",
      "rusty-plum-daily-sales-report",
      "dunn-daily-reports",
    ]) {
      await page.goto(`/app/analytics/${path}`);
      await expect(page).toHaveURL(/\/app\/analytics\/?(?:\?.*)?$/);
      await expect(
        page.getByRole("heading", { name: "Reports", exact: true }),
      ).toBeVisible();
      await expect(cards).toHaveCount(0);
    }
    expect(calls).toEqual([]);
  });
}

test("platform admins see Daily Reports only under Admin tools", async ({
  page,
}) => {
  await login(page, "platform");
  await page.goto("/app/analytics?brand=rusty_taco");
  const link = page.getByRole("link", { name: /Daily Reports/ });
  await expect(
    page
      .getByRole("region", { name: "Admin tools", exact: true })
      .locator(link),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Reports", exact: true }).locator(link),
  ).toHaveCount(0);
});

// UI-only report fixtures: sign-in, current access, contexts, and module guards
// remain real. Only these named reporting data endpoints are intercepted.
for (const account of ["corporate", "platform"] as const) {
  test(`${account} uses the standard Dunn Item Sales report with role-appropriate controls [report fixtures]`, async ({
    page,
  }, info) => {
    let canManageGroups = true;
    let catalogRequests = 0;
    const coffee = {
      itemId: "xf:3470",
      itemName: "Synthetic coffee",
      buttonNames: ["Synthetic coffee"],
    };
    const espresso = {
      itemId: "xf:1234",
      itemName: "Synthetic espresso",
      buttonNames: ["Synthetic espresso"],
    };
    const group = {
      id: 81,
      name: "Synthetic coffee group",
      version: 3,
      items: [coffee],
      defaultStoreIds: [9001, 9002],
      createdAt: "2026-11-01",
      updatedAt: "2026-11-01",
      archivedAt: null,
    };
    await page.route(
      "**/api/dunn/item-sales/bootstrap?groupCodeSystem=xformity",
      (route) =>
        route.fulfill({
          json: {
            availableThrough: "2026-11-10",
            stores: [
              { id: 9001, name: "Coffee Central" },
              { id: 9002, name: "Coffee East" },
            ],
            groups: [group],
            canManageGroups,
            canSearchCatalog: canManageGroups,
            canExport: true,
          },
        }),
    );
    await page.route(
      "**/api/dunn/item-sales/bootstrap?groupCodeSystem=xformity&source=xformity",
      (route) =>
        route.fulfill({
          json: {
            groups: [group],
            stores: [
              { id: 9001, name: "Coffee Central" },
              { id: 9002, name: "Coffee East" },
            ],
            canManageGroups,
            canSearchCatalog: canManageGroups,
            canExport: true,
            availableFrom: "2026-11-01",
            availableThrough: "2026-11-12",
            updatedAt: "2026-11-12T18:00:00Z",
          },
        }),
    );
    await page.route("**/api/dunn/item-sales/catalog", (route) => {
      catalogRequests++;
      const input = route.request().postDataJSON();
      expect(input.codeSystem).toBe("xformity");
      const items = [coffee, espresso].filter((item) =>
        input.search
          ? item.itemName.includes(input.search)
          : input.ids.includes(item.itemId.slice(3)),
      );
      return route.fulfill({
        json: {
          items: items.map((item) => ({
            ...item,
            firstSeen: null,
            lastSeen: "2026-11-10",
          })),
          availableThrough: "2026-11-10",
          truncated: false,
        },
      });
    });
    await page.route(
      "**/api/dunn/item-sales/groups/81?groupCodeSystem=xformity",
      (route) =>
        route.fulfill({
          json: {
            group: { ...group, ...route.request().postDataJSON(), version: 4 },
          },
        }),
    );
    await page.route(
      "**/api/dunn/item-sales/groups?groupCodeSystem=xformity",
      (route) =>
        route.fulfill({
          json: {
            group: {
              ...group,
              ...route.request().postDataJSON(),
              id: 82,
              version: 1,
            },
          },
        }),
    );
    await page.route("**/api/dunn/item-sales/audit?**", (route) => {
      expect(
        new URL(route.request().url()).searchParams.get("groupCodeSystem"),
      ).toBe("xformity");
      return route.fulfill({
        json: {
          entries: [
            {
              id: 1,
              groupId: group.id,
              version: 3,
              action: "updated",
              actorEmail: "editor@example.test",
              createdAt: "2026-11-10T12:00:00Z",
              before: group,
              after: group,
              changes: ["Added Synthetic coffee (#xf:3470)."],
            },
          ],
          nextCursor: null,
        },
      });
    });
    await page.route(
      "**/api/dunn/item-sales/export?groupCodeSystem=xformity",
      (route) =>
        route.fulfill({
          contentType: "text/csv",
          headers: {
            "content-disposition": 'attachment; filename="items.csv"',
          },
          body: "store_id,item_id,quantity\n9001,3470,2\n",
        }),
    );
    await login(page, account);
    if (account === "platform") await page.goto("/app/analytics");
    await page
      .getByRole("tablist", { name: "Filter by brand" })
      .getByRole("tab", { name: /^Dunn Brothers\b/ })
      .click();
    const modes =
      account === "corporate"
        ? ["group editing", "saved groups only"]
        : ["group editing"];
    for (const mode of modes) {
      await test.step(mode, async () => {
        canManageGroups = mode === "group editing";
        catalogRequests = 0;
        await page.goto("/app/analytics/item-sales");

        const controls = page.getByRole("region", { name: "Report controls" });
        await expect(page.getByText("No items selected yet")).toBeVisible();
        await controls
          .getByRole("button", { name: /^Saved item group/ })
          .click();
        await controls
          .getByRole("button", { name: /^Synthetic coffee group/ })
          .click();
        await expect(
          page.getByRole("heading", { name: "Export summary" }),
        ).toBeVisible();
        await expect(
          page.getByRole("row").filter({ hasText: coffee.itemName }),
        ).toBeVisible();
        const stores = controls.getByRole("button", { name: /^Stores / });
        await expect(stores).toHaveAttribute("aria-expanded", "false");
        await expect(page.getByLabel("Search stores")).toBeHidden();
        await stores.click();
        await page.getByLabel("Search stores").fill("East");
        await expect(page.getByLabel(/9001.*Coffee Central/)).toBeHidden();
        await page.getByLabel(/9002.*Coffee East/).uncheck();
        await stores.click();
        await expect(stores).toContainText("#9001 Coffee Central");

        const manage = page.getByRole("button", { name: "More group options" });
        if (canManageGroups) {
          await manage.click();
          await expect(
            page.getByRole("button", {
              name: "Rename or change default stores…",
            }),
          ).toBeVisible();
          const archive = page.getByRole("button", { name: "Archive group…" });
          const history = page.getByRole("button", {
            name: /Group change history/,
          });
          if (account === "platform") {
            await expect(archive).toBeVisible();
            await expect(history).toBeVisible();
          } else {
            await expect(archive).toHaveCount(0);
            await expect(history).toHaveCount(0);
          }
          await manage.click();
          if (account === "platform") {
            await history.click();
            await expect(
              page.getByText("Added Synthetic coffee (#3470)."),
            ).toBeVisible();
            await history.click();
          }
        } else {
          await expect(
            page.getByRole("button", {
              name: /New group|Save changes|Save as copy|More group options|Archive group|Group change history|Paste codes|Remove Synthetic coffee/,
            }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("searchbox", {
              name: "Search products by name or xFormity code",
            }),
          ).toHaveCount(0);
        }

        const request = page.waitForRequest(
          (req) =>
            new URL(req.url()).pathname === "/api/dunn/item-sales/export" &&
            req.method() === "POST",
        );
        const download = page.waitForEvent("download");
        await controls.getByRole("button", { name: "Export CSV" }).click();
        const savedExport = (await request).postDataJSON();
        const savedParameters = {
          groupId: 81,
          groupVersion: 3,
          startDate: "2026-11-04",
          endDate: "2026-11-10",
          storeIds: [9001],
        };
        expect(savedExport).toEqual(savedParameters);
        expect((await download).suggestedFilename()).toEqual("items.csv");
        if (!canManageGroups) {
          const bi = page.getByRole("radio", { name: "BI Tool" });
          await expect(page.getByRole("radio", { name: "Plum" })).toBeChecked();
          await bi.click();
          await expect(bi).toBeChecked();
          await expect(
            page.getByText("BI updated at", { exact: true }),
          ).toBeVisible();
          const biRequest = page.waitForRequest(
            "**/api/dunn/item-sales/export?groupCodeSystem=xformity",
          );
          const biDownload = page.waitForEvent("download");
          await controls.getByRole("button", { name: "Export CSV" }).click();
          expect((await biRequest).postDataJSON()).toEqual({
            ...savedParameters,
            source: "xformity",
          });
          await biDownload;
          await page.getByRole("radio", { name: "Plum" }).click();
          await expect(
            page.getByText("BI updated at", { exact: true }),
          ).toBeHidden();
          expect(catalogRequests).toBe(0);
          return;
        }
        await page
          .getByRole("searchbox", {
            name: "Search products by name or xFormity code",
          })
          .fill("espresso");
        await page
          .getByRole("button", { name: "Add Synthetic espresso, item 1234" })
          .click();
        const itemExport = page.waitForRequest(
          "**/api/dunn/item-sales/export?groupCodeSystem=xformity",
        );
        const itemDownload = page.waitForEvent("download");
        await controls.getByRole("button", { name: "Export CSV" }).click();
        expect((await itemExport).postDataJSON()).toMatchObject({
          items: [coffee, espresso],
          storeIds: [9001],
        });
        expect((await itemDownload).suggestedFilename()).toBe("items.csv");

        const update = page.waitForRequest(
          "**/api/dunn/item-sales/groups/81?groupCodeSystem=xformity",
        );
        await page
          .getByRole("button", { name: "Save changes", exact: true })
          .click();
        expect((await update).postDataJSON()).toMatchObject({
          version: 3,
          name: group.name,
          items: [coffee, espresso],
          defaultStoreIds: [9001],
        });
        await expect(
          page.getByText(/Saved “Synthetic coffee group”/),
        ).toBeVisible();

        await page.getByRole("button", { name: "New group" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Group name").fill("Morning drinks");
        const create = page.waitForRequest(
          "**/api/dunn/item-sales/groups?groupCodeSystem=xformity",
        );
        await dialog.getByRole("button", { name: "Save group" }).click();
        expect((await create).postDataJSON()).toMatchObject({
          name: "Morning drinks",
          items: [coffee, espresso],
        });
        await expect(dialog).toBeHidden();
        await expect(
          controls.getByRole("button", { name: /^Saved item group/ }),
        ).toContainText("Morning drinks");
        await page.screenshot({
          path: info.outputPath(`${account}-item-sales.png`),
          fullPage: true,
        });
      });
    }
  });
}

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
