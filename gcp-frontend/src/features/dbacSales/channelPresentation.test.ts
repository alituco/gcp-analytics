import assert from "node:assert/strict";
import test from "node:test";
import { channelPresentation } from "./channelPresentation";
import type {
  DbacChannelSummary,
  DbacFilters,
  DbacSalesResponse,
  DbacTotals,
} from "./types";

const filters: DbacFilters = {
  start: "2026-10-01",
  end: "2026-10-07",
  comparison: "prior",
  source: "all",
  payments: ["paid"],
};
const channel = (
  id: DbacChannelSummary["channel"],
  net: number,
  orders: number,
): DbacChannelSummary => ({
  channel: id,
  label: id,
  orders,
  grossSales: net + 10,
  discounts: 5,
  refunds: 5,
  netSales: net,
  aov: net / orders,
  share: net / 350,
  comparisonNetSales: net / 2,
  comparisonShare: net / 350,
  series: [],
});
const totals = (netSales: number, orders: number): DbacTotals => ({
  orders,
  quantity: orders,
  grossSales: netSales + 30,
  discounts: 15,
  refunds: 15,
  netSales,
  shipping: 0,
  tax: 0,
  totalSales: netSales,
  aov: orders ? netSales / orders : null,
});
const response = (): DbacSalesResponse => ({
  brand: "dunn_brothers",
  shopDomain: "example.myshopify.com",
  timezone: "America/Chicago",
  currency: "USD",
  filters,
  comparisonPeriod: { start: "2026-09-24", end: "2026-09-30" },
  itemComparisonPeriod: { start: "2025-10-01", end: "2025-10-07" },
  series: [],
  items: [],
  updatedAt: null,
  warnings: [],
  coverage: {
    firstOrderDate: null,
    lastOrderDate: null,
    comparisonAvailable: true,
    itemComparisonAvailable: false,
  },
  capabilities: {
    channelMapping: true,
    sourceFiltering: true,
    paymentFiltering: true,
    refunds: true,
    itemNetSales: true,
  },
  channels: [
    channel("ecomm", 100, 1),
    channel("wholesale", 200, 2),
    channel("unclassified", 50, 1),
  ],
  sources: [
    {
      source: "shop",
      label: "Shop",
      orders: 4,
      grossSales: 380,
      discounts: 15,
      refunds: 15,
      netSales: 350,
      aov: 87.5,
      share: 1,
      comparisonNetSales: 175,
      comparisonShare: 1,
      series: [],
    },
  ],
  current: totals(350, 4),
  comparison: totals(175, 4),
});

test("invoice totals, source series and shares use a consistent basis without altering AOV", () => {
  const data = response();
  data.channels![2].channel = "fh_roasted";
  data.channels!.forEach((row, index) => {
    row.invoiceSales = [100, 200, 350][index];
    row.invoiceFreight = [0, 10, 25][index];
    row.comparisonInvoiceSales = [80, 120, 100][index];
    row.comparisonInvoiceFreight = 0;
    row.series = [
      {
        date: "2026-10-01",
        comparisonDate: "2026-09-24",
        netSales: row.netSales,
        comparisonNetSales: row.comparisonNetSales,
        invoiceSales: row.invoiceSales,
        invoiceFreight: row.invoiceFreight,
        comparisonInvoiceSales: row.comparisonInvoiceSales,
        comparisonInvoiceFreight: 0,
      },
    ];
  });
  const original = structuredClone(data);
  const view = channelPresentation(data, filters, true, true);
  assert.equal(view.sales, 685);
  assert.equal(view.comparisonSales, 300);
  assert.equal(view.breakdown[2].sales, 375);
  assert.equal(view.breakdown[2].share, 375 / 685);
  assert.equal(view.breakdown[2].series[0].sales, 375);
  assert.equal(view.breakdown[2].series[0].comparisonSales, 100);
  assert.equal(view.totals.aov, data.current.aov);
  assert.equal(channelPresentation(data, filters).sales, 350);
  assert.deepEqual(data, original);
  data.channels![2].invoiceFreight = null;
  assert.equal(channelPresentation(data, filters, true, true).sales, null);
  assert.equal(channelPresentation(data, filters, false, true).sales, 650);
});

test("all-channel mix and table conserve the report's net sales, orders and shares", () => {
  const data = response();
  const view = channelPresentation(data, filters);
  assert.equal(view.channels, true);
  assert.equal(view.rail.length, 3);
  assert.equal(
    view.breakdown.reduce((total, row) => total + row.netSales!, 0),
    data.current.netSales,
  );
  assert.equal(
    view.breakdown.reduce((total, row) => total + row.orders, 0),
    data.current.orders,
  );
  assert.equal(
    view.breakdown.reduce((total, row) => total + row.share!, 0),
    1,
  );
  assert.equal(view.filtered, false);
  assert.equal(view.totals.netSales, data.current.netSales);
  assert.equal(view.totals.grossSales, data.current.grossSales);
  assert.equal(view.totals.discounts, data.current.discounts);
  assert.equal(view.totals.refunds, data.current.refunds);
  assert.equal(view.totals.aov, data.current.aov);
  assert.equal(view.comparisonNetSales, data.comparison!.netSales);
});

test("category selection keeps every mix/table row and the all-channel footer", () => {
  const data = response();
  data.current = { ...data.current, netSales: 200, orders: 2 };
  data.comparison = { ...data.comparison!, netSales: 100 };
  const view = channelPresentation(data, {
    ...filters,
    businessChannel: "wholesale",
  });
  assert.equal(view.rail.length, 3);
  assert.deepEqual(
    view.breakdown.map((row) => row.channel),
    ["ecomm", "wholesale", "unclassified"],
  );
  assert.equal(view.breakdown[1].netSales, data.current.netSales);
  assert.equal(view.breakdown[1].orders, data.current.orders);
  assert.equal(view.breakdown[1].share, 200 / 350);
  assert.equal(view.breakdown[1].comparisonShare, 200 / 350);
  assert.equal(view.rail[1].share, 200 / 350);
  assert.equal(view.rail[1].selected, true);
  assert.equal(view.filtered, true);
  assert.equal(view.totals.netSales, 350);
  assert.equal(view.totals.orders, 4);
  assert.equal(view.comparisonNetSales, 175);
});

test("the footer weights initial reporting order values instead of using period net divided by orders", () => {
  const data = response();
  data.channels![0].aov = 300;
  data.channels![1].aov = 50;
  data.channels![2].aov = 0;
  data.channels!.push({ ...channel("fh_roasted", -10, 0), aov: null });
  const view = channelPresentation(data, filters);
  assert.equal(view.totals.netSales, 340);
  assert.equal(view.totals.orders, 4);
  assert.equal(view.totals.aov, 100);
  assert.notEqual(view.totals.aov, view.totals.netSales! / view.totals.orders);
  data.channels![1].aov = null;
  assert.equal(channelPresentation(data, filters).totals.aov, null);
});

test("channel averages are not combined when the reporting currency is unknown", () => {
  const data = response();
  data.currency = null;
  data.current.aov = null;
  assert.equal(channelPresentation(data, filters).totals.aov, null);
});

test("missing financial evidence and negative sales remain unavailable or signed", () => {
  const data = response();
  data.current.netSales = null;
  data.comparison = null;
  data.channels![1].netSales = null;
  data.channels!.forEach((row) => {
    row.share = null;
    row.comparisonNetSales = null;
    row.comparisonShare = null;
  });
  const unknown = channelPresentation(data, {
    ...filters,
    businessChannel: "wholesale",
  });
  assert.equal(unknown.breakdown[1].netSales, null);
  assert.equal(unknown.breakdown[1].share, null);
  assert.equal(unknown.breakdown[1].comparisonShare, null);
  assert.equal(unknown.totals.netSales, null);
  assert.equal(unknown.comparisonNetSales, null);
  data.current.netSales = -20;
  data.channels![1].netSales = -20;
  const negative = channelPresentation(data, {
    ...filters,
    businessChannel: "wholesale",
  });
  assert.equal(negative.breakdown[1].netSales, -20);
  assert.equal(negative.totals.netSales, 130);
});

test("unavailable mapping or absent channel summaries preserve the source fallback", () => {
  for (const unavailable of ["capability", "summaries"] as const) {
    const data = response();
    if (unavailable === "capability") data.capabilities.channelMapping = false;
    else delete data.channels;
    const view = channelPresentation(data, {
      ...filters,
      source: "shop",
      businessChannel: "wholesale",
    });
    assert.equal(view.channels, false);
    assert.deepEqual(
      view.breakdown.map((row) => row.source),
      ["shop"],
    );
    assert.equal(view.breakdown[0].netSales, 350);
    assert.equal(view.breakdown[0].share, 1);
    assert.equal(view.breakdown[0].selected, true);
    assert.equal(view.selectedLabel, null);
    assert.equal(view.filtered, true);
    assert.strictEqual(view.totals, data.current);
    assert.equal(view.comparisonNetSales, data.comparison!.netSales);
  }
});

test("missing earlier-order activity does not hide a known placed-cohort average", () => {
  const data = response();
  const earlier: DbacChannelSummary = {
    ...channel("fh_roasted", 0, 0),
    aov: null,
  };
  data.channels!.push(earlier);
  const completeAov = channelPresentation(data, filters).totals.aov;
  assert.equal(completeAov, data.current.aov);
  earlier.netSales = null;
  earlier.grossSales = null;
  const incomplete = channelPresentation(data, filters);
  assert.equal(incomplete.totals.netSales, null);
  assert.equal(incomplete.totals.aov, completeAov);
});

test("freight changes channel totals, shares and comparisons while preserving merchandise and AOV", () => {
  const data = response();
  data.channels!.forEach((row, index) => {
    row.shipping = [10, 20, -5][index];
    row.comparisonShipping = [0, 10, -2][index];
    row.series = [
      {
        date: "2026-10-01",
        comparisonDate: "2026-09-24",
        netSales: row.netSales,
        shipping: row.shipping,
        comparisonNetSales: row.comparisonNetSales,
        comparisonShipping: row.comparisonShipping,
      },
    ];
  });
  const original = structuredClone(data);
  const view = channelPresentation(data, filters, true);
  assert.equal(view.sales, 375);
  assert.equal(view.comparisonSales, 183);
  assert.equal(view.breakdown[1].sales, 220);
  assert.equal(view.breakdown[1].comparisonSales, 110);
  assert.equal(view.breakdown[1].share, 220 / 375);
  assert.equal(view.breakdown[1].comparisonShare, 110 / 183);
  assert.equal(view.breakdown[1].series[0].sales, 220);
  assert.equal(view.breakdown[1].series[0].comparisonSales, 110);
  assert.equal(view.totals.aov, data.current.aov);
  assert.equal(view.totals.netSales, 350);
  assert.deepEqual(data, original);
  // Selecting a channel must not shrink the full mix/table denominator.
  data.current = { ...data.current, netSales: 200, shipping: 20 };
  const selected = channelPresentation(
    data,
    { ...filters, businessChannel: "wholesale" },
    true,
  );
  assert.equal(selected.sales, 375);
  assert.equal(selected.breakdown[1].share, 220 / 375);
  assert.equal(selected.breakdown[1].selected, true);
});

test("missing shipping hides inclusive totals/shares and keeps net-only reporting available", () => {
  const data = response();
  data.channels!.forEach((row) => {
    row.shipping = 0;
    row.comparisonShipping = 0;
  });
  delete data.channels![1].shipping;
  const view = channelPresentation(data, filters, true);
  assert.equal(view.sales, null);
  assert.equal(view.breakdown[1].sales, null);
  assert(view.breakdown.every((row) => row.share === null));
  assert.equal(view.comparisonSales, 175);
  assert.equal(channelPresentation(data, filters, false).sales, 350);
});

test("source fallback supports the same inclusive metric without adding shipping to item sales", () => {
  const data = response();
  data.capabilities.channelMapping = false;
  data.current.shipping = 25;
  data.comparison!.shipping = 8;
  data.sources[0].shipping = 25;
  data.sources[0].comparisonShipping = 8;
  const view = channelPresentation(data, filters, true);
  assert.equal(view.sales, 375);
  assert.equal(view.comparisonSales, 183);
  assert.equal(view.breakdown[0].share, 1);
  assert.strictEqual(view.totals, data.current);
  assert.equal(data.current.netSales, 350);
});
