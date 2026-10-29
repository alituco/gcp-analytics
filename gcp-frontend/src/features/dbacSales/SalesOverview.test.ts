import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNELS } from "./channelMapping";
import type { DbacChannelSummary, DbacSalesResponse } from "./types";

require.extensions[".css"] = (module) => {
  module.exports = {};
};
(globalThis as typeof globalThis & { React: typeof React }).React = React;
const exportPath = require.resolve("./exports");
const exportsModule = require(exportPath) as typeof import("./exports");
const downloads: Parameters<typeof exportsModule.downloadCsv>[] = [];
require.cache[exportPath]!.exports = {
  ...exportsModule,
  downloadCsv: (...args: Parameters<typeof exportsModule.downloadCsv>) => {
    downloads.push(args);
  },
};
const { SalesOverview } =
  require("./SalesOverview") as typeof import("./SalesOverview");

function response(): DbacSalesResponse {
  const channels: DbacChannelSummary[] = CHANNELS.map((channel) => ({
    channel,
    label: channel,
    orders: 0,
    grossSales: 0,
    discounts: 0,
    refunds: 0,
    netSales: 0,
    shipping: 0,
    invoiceAdjustment: 0,
    aov: null,
    share: 0,
    comparisonNetSales: 0,
    comparisonShipping: 0,
    comparisonInvoiceAdjustment: 0,
    comparisonShare: 0,
    series: [],
  }));
  Object.assign(channels[0], {
    orders: 1,
    grossSales: 20,
    refunds: 5,
    netSales: 15,
    shipping: 3,
    aov: 20,
  });
  Object.assign(channels[1], {
    refunds: 30,
    netSales: -30,
    invoiceAdjustment: -10,
  });
  Object.assign(channels[2], {
    orders: 2,
    grossSales: 100,
    discounts: 100,
    shipping: 8,
    invoiceAdjustment: 100,
    aov: 50,
  });
  return {
    brand: "dunn_brothers",
    shopDomain: "example.myshopify.com",
    timezone: "America/Chicago",
    currency: "USD",
    financialBasis: "sales_events",
    filters: {
      start: "2026-10-01",
      end: "2026-10-07",
      comparison: "yoy",
      source: "all",
      payments: ["paid"],
    },
    current: {
      orders: 3,
      quantity: 0,
      grossSales: 120,
      discounts: 100,
      refunds: 35,
      netSales: -15,
      shipping: 11,
      tax: 7,
      totalSales: 3,
      invoiceAdjustment: 90,
      aov: 40,
    },
    comparison: null,
    comparisonPeriod: null,
    itemComparisonPeriod: null,
    channels,
    sources: [],
    items: [],
    series: [],
    updatedAt: null,
    coverage: {
      firstOrderDate: null,
      lastOrderDate: null,
      comparisonAvailable: false,
      itemComparisonAvailable: false,
      financialComplete: true,
    },
    capabilities: {
      channelMapping: true,
      sourceFiltering: true,
      paymentFiltering: true,
      refunds: true,
      itemNetSales: true,
    },
    warnings: [],
  };
}

function props(
  data: DbacSalesResponse,
  selected: "all" | DbacChannelSummary["channel"] = "all",
) {
  return {
    data,
    loading: false,
    selected,
    onSelect: () => undefined,
    onOrders: () => undefined,
    periodLabel: "FY2026 · P10",
    flaggedPeriods: [],
  };
}

function metric(
  data: DbacSalesResponse,
  selected: "all" | DbacChannelSummary["channel"] = "all",
) {
  const html = renderToStaticMarkup(
    React.createElement(SalesOverview, props(data, selected)),
  );
  return {
    html,
    value: html.match(/Average order value<\/span><strong>([^<]+)/)?.[1],
  };
}

test("overview and channel rows use adjusted initial order values, not period sales per order", () => {
  const data = response();
  const original = structuredClone(data);
  const all = metric(data);
  assert.equal(all.value, "$40.00");
  assert.equal(metric(data, "fh_roasted").value, "$50.00");
  assert.equal(metric(data, "ecomm").value, "$20.00");
  assert.ok(all.html.includes("Excludes shipping, tax and later changes"));
  assert.ok(all.html.includes("<th title="));
  assert.match(all.html, />Average order value<\/th>/);
  assert.ok(!all.html.includes("Shopify AOV"));
  assert.match(
    all.html,
    /FH Roasted<\/button><\/th><td>2<\/td>.*?<td>\$50\.00<\/td>/,
  );
  // Total sales are $86 (including shipping and later reversals), not $120.
  assert.notEqual(all.value, "$28.67");
  assert.deepEqual(data, original);
});

test("missing placed-order prices stay unavailable without hiding known channels or cohorts", () => {
  const data = response();
  data.channels![2].aov = null;
  assert.equal(metric(data).value, "—");
  assert.equal(metric(data, "fh_roasted").value, "—");
  assert.equal(metric(data, "ecomm").value, "$20.00");

  data.channels![2].aov = 50;
  // A known reversal on an earlier order has no placed-order denominator.
  assert.equal(metric(data).value, "$40.00");
  data.channels![1].netSales = null;
  assert.equal(metric(data).value, "$40.00");
  assert.equal(metric(data, "fh_roasted").value, "$50.00");
});

test("zero orders have no average and weighting rounds only for display", () => {
  const data = response();
  assert.equal(metric(data, "wholesale").value, "—");
  data.channels!.forEach((row) => {
    row.orders = 0;
    row.aov = null;
  });
  assert.equal(metric(data).value, "—");
  data.channels![0].orders = 1;
  data.channels![0].aov = 0;
  assert.equal(metric(data).value, "$0.00");
  data.channels![0].aov = 0.1;
  data.channels![2].orders = 3;
  data.channels![2].aov = 100 / 3;
  assert.equal(metric(data).value, "$25.03");
});

test("individually numeric channel values cannot create a USD average without a reporting currency", () => {
  const data = response();
  data.currency = null;
  data.current.aov = null;
  assert.equal(metric(data).value, "—");
  const selected = metric(data, "fh_roasted");
  assert.equal(selected.value, "—");
  assert.doesNotMatch(selected.html, /<td>\$50\.00<\/td>/);
});

type ClickableElement = React.ReactElement<{
  children?: React.ReactNode;
  onClick?: () => void;
}>;

function descendants(node: React.ReactNode): ClickableElement[] {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!React.isValidElement<ClickableElement["props"]>(node)) return [];
  return [node, ...descendants(node.props.children)];
}

test("channel export uses the Average order value label and each channel's adjusted API value", (context) => {
  const data = response();
  downloads.length = 0;
  // Read the export button's actual handler without installing a browser DOM.
  context.mock.method(React, "useState", (() => [
    null,
    () => undefined,
  ]) as typeof React.useState);
  const button = descendants(SalesOverview(props(data, "fh_roasted"))).find(
    (element) =>
      element.type === "button" && element.props.children === "Export CSV",
  );
  assert.ok(button?.props.onClick);
  button.props.onClick();
  assert.equal(downloads.length, 1);
  const [name, rows] = downloads[0];
  assert.equal(name, "shopify-channels-2026-10-01.csv");
  const aovIndex = rows[0].indexOf("Average order value");
  assert.ok(aovIndex >= 0);
  assert.equal(rows[0].includes("Shopify AOV"), false);
  assert.equal(rows.find((row) => row[0] === "FH Roasted")?.[aovIndex], 50);
  assert.equal(rows.find((row) => row[0] === "E-commerce")?.[aovIndex], 20);
  assert.equal(rows.find((row) => row[0] === "Wholesale")?.[aovIndex], null);
  assert.match(exportsModule.csvText(rows), /"Average order value"/);

  data.currency = null;
  descendants(SalesOverview(props(data)))
    .find(
      (element) =>
        element.type === "button" && element.props.children === "Export CSV",
    )
    ?.props.onClick?.();
  assert.equal(
    downloads[1][1].find((row) => row[0] === "FH Roasted")?.[aovIndex],
    null,
  );
});
