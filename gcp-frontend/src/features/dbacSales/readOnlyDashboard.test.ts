import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DbacSalesResponse } from "./types";

// Node's renderer does not process CSS modules. Component behavior remains real.
require.extensions[".css"] = (module) => {
  module.exports = {};
};
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let canManage = false;
let accessProfile = "dbac_reporting";
const resourceAccess: { key: string; enabled: boolean }[] = [];
const authPath = require.resolve("../../lib/auth/useRequireAnalyticsModule");
require(authPath);
require.cache[authPath]!.exports = {
  useRequireAnalyticsModule: () => ({
    checking: false,
    user: { role: "viewer", accessProfile },
    hasCapability: (capability: string) =>
      canManage && capability === "dbac.sales.manage",
  }),
};
const sessionPath = require.resolve("./dashboardSession");
const session = require(sessionPath);
const totals = {
  orders: 2,
  quantity: 2,
  netSales: 100,
  grossSales: 100,
  discounts: 0,
  refunds: 0,
  shipping: 0,
  tax: 0,
  totalSales: 100,
  aov: 50,
  invoiceAdjustment: 5,
  invoiceAdjustmentAdded: 10,
  invoiceAdjustmentReversed: 5,
  missingInvoiceOrders: 2,
  comparisonMissingInvoiceOrders: 1,
};
const data = {
  filters: {
    start: "2026-10-01",
    end: "2026-10-25",
    source: "all",
    comparison: "yoy",
    payments: [],
  },
  currency: "USD",
  shopDomain: "test.myshopify.com",
  current: totals,
  series: [],
  channels: [{ channel: "fh_roasted", ...totals, series: [] }],
} as unknown as DbacSalesResponse;
require.cache[sessionPath]!.exports = {
  ...session,
  useDashboardResource: (
    key: string,
    _loader: unknown,
    options: { enabled: boolean },
  ) => {
    resourceAccess.push({ key, enabled: options.enabled });
    return {
      data: key.startsWith("calendar:")
        ? {
            periods: [],
            timezone: "America/Chicago",
            today: "2026-10-28",
            coverage: { start: "2025-01-01", end: "2026-10-27" },
          }
        : key.startsWith("sales:")
          ? data
          : null,
      error: null,
      loading: false,
      refresh: () => undefined,
    };
  },
};
const { DbacSalesDashboard } =
  require("./DbacSalesDashboard") as typeof import("./DbacSalesDashboard");
const { SalesOverview } =
  require("./SalesOverview") as typeof import("./SalesOverview");

test("DBAC grants control reader and manager surfaces for standard and reporting viewers", (context) => {
  const calls: RequestInit[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options: RequestInit = {}) => {
      calls.push(options);
      throw new Error("Rendering reporting must not write to the API");
    },
  );
  for (const profile of ["standard", "dbac_reporting"]) {
    accessProfile = profile;
    canManage = false;
    resourceAccess.length = 0;
    const html = renderToStaticMarkup(React.createElement(DbacSalesDashboard));
    for (const text of [
      "Overview",
      "Item performance",
      "View orders",
      "Export CSV",
    ])
      assert.ok(html.includes(text), text);
    for (const text of [
      "Flags &amp; mapping",
      "Review order pricing",
      "Review reversals",
      "missing →",
      "Order lookup",
      "Order review",
      "Companies",
      "Customers",
    ])
      assert.ok(!html.includes(text), text);
    for (const key of ["ongoing-review", "workbook-flags"])
      assert.deepEqual(
        resourceAccess.filter((access) => access.key === key),
        [{ key, enabled: false }],
      );
    assert.equal(calls.length, 0);

    canManage = true;
    const managedHtml = renderToStaticMarkup(
      React.createElement(DbacSalesDashboard),
    );
    assert.ok(managedHtml.includes("Flags &amp; mapping"));
    assert.ok(managedHtml.includes("Review order pricing"));
    assert.ok(managedHtml.includes("Review reversals"));
    assert.ok(
      resourceAccess.some(
        (access) => access.key === "ongoing-review" && access.enabled,
      ),
    );
  }
});

test("reporting overview keeps read drilldowns but omits flag, price and reversal correction controls", () => {
  const props = {
    data,
    loading: false,
    selected: "all" as const,
    onSelect: () => undefined,
    onOrders: () => undefined,
    periodLabel: "P10",
    flaggedPeriods: [
      { key: "2026-P10", year: 2026, number: 10, pendingCount: 3 },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(SalesOverview, props));
  assert.ok(html.includes("View orders"));
  for (const text of [
    "Review 3",
    "Review reversals",
    "Review order pricing",
    "missing →",
  ])
    assert.ok(!html.includes(text), text);
  const withManagement = renderToStaticMarkup(
    React.createElement(SalesOverview, {
      ...props,
      onReview: () => undefined,
      onMissingPrices: () => undefined,
      onPricing: () => undefined,
      onReversals: () => undefined,
    }),
  );
  assert.ok(withManagement.includes("Review 3"));
  assert.ok(withManagement.includes("Review reversals"));
  assert.ok(withManagement.includes("Review order pricing"));
});

test("real sidebar and header menu lists expose exactly the reporting modules", () => {
  const {
    MENUITEMS,
  } = require("../../../shared/layouts-components/sidebar/nav");
  const { filterMenuItemsForAccess } =
    require("../../../shared/layouts-components/sidebar/navAccess") as typeof import("../../../shared/layouts-components/sidebar/navAccess");
  const flatten = (
    items: { moduleId?: string; children?: unknown[] }[],
  ): string[] =>
    items.flatMap((item) =>
      item.moduleId
        ? [item.moduleId]
        : flatten((item.children ?? []) as typeof items),
    );
  const context = {
    role: "viewer",
    accessProfile: "dbac_reporting",
    accessibleBrands: ["dunn_brothers"],
    capabilities: ["analytics.read", "dbac.sales.read"],
  };
  const reportMenu = filterMenuItemsForAccess(MENUITEMS, context);
  assert.deepEqual(flatten(reportMenu).sort(), [
    "daily-sales",
    "dbac-sales",
    "hourly-sales",
    "weekly-sales",
  ]);
  assert.equal(
    reportMenu.some((item) => item.title === "Beta Features"),
    false,
  );
  const normalMenu = filterMenuItemsForAccess(MENUITEMS, {
    ...context,
    accessProfile: "standard",
    capabilities: ["analytics.read"],
  });
  assert.equal(flatten(normalMenu).includes("dbac-sales"), false);
  const adminMenu = filterMenuItemsForAccess(MENUITEMS, {
    ...context,
    role: "admin",
    accessProfile: "standard",
    capabilities: ["analytics.read", "dbac.sales.read", "dbac.sales.manage"],
  });
  assert.equal(flatten(adminMenu).includes("dbac-sales"), true);
  assert.equal(flatten(adminMenu).includes("export-data"), true);
});
