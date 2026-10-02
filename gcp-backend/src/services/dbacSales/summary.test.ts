import test from "node:test";
import assert from "node:assert/strict";
import { parseFilters } from "./filters";
import {
  allocateCents,
  cents,
  currentUnits,
  source,
  summarize,
  summarizeOrders,
  type ItemRow,
  type OrderRow,
  type Snapshot,
} from "./summary";

const order = (
  id: string,
  date: string,
  extra: Partial<OrderRow> = {},
): OrderRow => ({
  id,
  date,
  name: `#${id}`,
  currency: "USD",
  payment_status: "PAID",
  fulfillment_status: "FULFILLED",
  is_test: false,
  cancelled_at: null,
  taxes_included: false,
  subtotal: "9.99",
  original_subtotal: "12.00",
  original_discounts: "3.00",
  total: "11.99",
  discounts: "2.01",
  refunds: "3.00",
  shipping: "1.00",
  tax: "1.00",
  source_name: "web",
  sales_channel: "Online Store",
  tags: null,
  snapshot_id: id,
  source_snapshot_id: id,
  ...extra,
});
const item = (
  orderId: string,
  lineId: string,
  variantId: string,
  extra: Partial<ItemRow> = {},
): ItemRow => ({
  order_id: orderId,
  line_id: lineId,
  product_id: "coffee",
  variant_id: variantId,
  sku: null,
  title: "Coffee",
  variant_title: variantId,
  quantity: "1",
  current_quantity: "1",
  unit_price: "10.00",
  discounted_unit_price: "7.00",
  ...extra,
});
const snapshot = (
  orders: OrderRow[],
  items: ItemRow[],
  extra: Partial<Snapshot> = {},
): Snapshot => ({
  orders,
  items,
  firstOrderDate: "2023-01-01",
  lastOrderDate: "2026-10-01",
  updatedAt: "2026-10-01T20:00:00Z",
  sourceFiltering: true,
  metadataVersioned: true,
  ...extra,
});

test("financial snapshots are counted once per order, refunds not double-subtracted, and allocation conserves cents", () => {
  const data = snapshot(
    [order("1", "2026-09-01")],
    [item("1", "a", "v1"), item("1", "b", "v2")],
  );
  const result = summarize(
    data,
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(result.current.orders, 1);
  assert.equal(result.current.netSales, 9.99);
  assert.equal(result.current.aov, 9.99);
  assert.equal(result.current.grossSales, 15);
  assert.equal(result.current.refunds, 3);
  assert.equal(result.current.quantity, 2);
  assert.deepEqual(
    result.items.map((entry) => entry.netSales),
    [5, 4.99],
  );
  assert.equal(
    result.items.reduce(
      (total, entry) => total + Math.round(entry.netSales! * 100),
      0,
    ),
    999,
  );
  assert.equal(result.series[0].netSales, result.current.netSales);
  assert.ok(result.warnings.some((warning) => warning.includes("estimate")));
});
test("returned zero quantities survive null fallback and unknown prices invalidate allocation", () => {
  assert.equal(
    currentUnits(item("1", "a", "v1", { current_quantity: 0, quantity: 7 })),
    0,
  );
  const data = snapshot(
    [order("1", "2026-09-01")],
    [
      item("1", "a", "v1"),
      item("1", "b", "v2", { discounted_unit_price: null, unit_price: null }),
    ],
  );
  const result = summarize(
    data,
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.deepEqual(
    result.items.map((entry) => entry.netSales),
    [null, null],
  );
  assert.equal(result.capabilities.itemNetSales, false);
  assert.equal(result.current.netSales, 9.99);
});
test("big-integer weighted allocation handles fractional prices, negative totals and deterministic ties", () => {
  assert.equal(cents("9.9949"), 999);
  assert.equal(cents("9.9950"), 1000);
  assert.equal(cents("-9.9950"), -1000);
  assert.deepEqual(allocateCents(5, [1n, 1n, 1n]), [2, 2, 1]);
  assert.deepEqual(allocateCents(-5, [1n, 1n, 1n]), [-2, -2, -1]);
  const result = allocateCents(10_000_000_000, [900_000_000_000_000_000n, 1n]);
  assert.equal(
    result.reduce((sum, value) => sum + value, 0),
    10_000_000_000,
  );
  assert.throws(() => allocateCents(1, [-1]));
});
test("drafts, tests, cancellations excluded; only current metadata permits source grouping", () => {
  const rows = [
    order("web", "2026-09-01"),
    order("recharge", "2026-09-01", { source_name: "294517" }),
    order("contract", "2026-09-01", { source_name: "subscription_contract" }),
    order("unknown", "2026-09-01", {
      source_name: "3890849",
      sales_channel: "Unknown app",
    }),
    order("stale", "2026-09-01", {
      source_name: "web",
      source_snapshot_id: "old",
    }),
    order("draft", "2026-09-01", {
      source_name: "shopify_draft_order",
      tags: ["Subscription"],
    }),
    order("test", "2026-09-01", { is_test: true }),
    order("cancel", "2026-09-01", { cancelled_at: "2026-09-02" }),
  ];
  const data = snapshot(
    rows,
    rows.map((row) => item(row.id, row.id, row.id)),
  );
  assert.equal(source(rows[3], data), "other");
  assert.equal(source(rows[4], data), "unavailable");
  assert.equal(
    source(
      order("shopapp", "2026-09-01", {
        source_name: "3890849",
        sales_channel: "Shop",
      }),
      data,
    ),
    "shop",
  );
  assert.equal(
    source(
      order("subsapp", "2026-09-01", {
        source_name: "subscription_contract_checkout_one",
      }),
      data,
    ),
    "subscriptions",
  );
  const all = summarize(
    data,
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(all.current.orders, 5);
  const subscriptions = summarize(
    data,
    parseFilters({
      start: "2026-09-01",
      end: "2026-09-01",
      source: "subscriptions",
    }),
  );
  assert.equal(subscriptions.current.orders, 2);
  assert.ok(
    subscriptions.warnings.some((warning) => warning.includes("partial")),
  );
});
test("missing source and historical comparison stay explicitly unavailable", () => {
  const data = snapshot([order("1", "2026-09-01")], [item("1", "a", "v1")], {
    sourceFiltering: false,
    firstOrderDate: "2026-01-01",
  });
  const result = summarize(
    data,
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(result.comparison, null);
  assert.equal(result.items[0].comparisonNetSales, null);
  assert.equal(result.sources[0].source, "unavailable");
  assert.equal(result.capabilities.sourceFiltering, false);
});
test("unclassified comparison evidence suppresses source growth even when current metadata is complete", () => {
  const rows = [
    order("now", "2026-09-01"),
    order("ly", "2025-09-01", { source_snapshot_id: "old" }),
  ];
  const result = summarize(
    snapshot(
      rows,
      rows.map((row) => item(row.id, row.id, "same")),
    ),
    parseFilters({ start: "2026-09-01", end: "2026-09-01", source: "shop" }),
  );
  assert.equal(result.current.orders, 1);
  assert.equal(result.comparison, null);
  assert.equal(result.items[0].comparisonNetSales, null);
  assert.equal(result.series[0].comparisonNetSales, null);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes(
        "0 selected-period orders and 1 comparison-period orders",
      ),
    ),
  );
});
test("tax-inclusive and mixed currency money stay unknown rather than combining incompatible figures", () => {
  const taxes = summarize(
    snapshot(
      [order("1", "2026-09-01", { taxes_included: true })],
      [item("1", "a", "v1")],
    ),
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(taxes.current.netSales, null);
  const mixed = summarize(
    snapshot(
      [order("1", "2026-09-01"), order("2", "2026-09-01", { currency: "CAD" })],
      [],
    ),
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(mixed.currency, null);
  assert.equal(mixed.current.netSales, null);
  assert.equal(mixed.current.totalSales, null);
});
test("LY item trends ignore overview prior choice and leap-day alignment does not duplicate money", () => {
  const orders = [
    order("now", "2028-02-29"),
    order("ly1", "2027-02-28"),
    order("ly2", "2027-03-01"),
  ];
  const result = summarize(
    snapshot(
      orders,
      orders.map((row) => item(row.id, row.id, "same")),
      { lastOrderDate: "2028-03-01" },
    ),
    parseFilters({
      start: "2028-02-28",
      end: "2028-03-01",
      comparison: "prior",
    }),
  );
  assert.equal(result.comparison?.netSales, 0);
  assert.equal(result.items[0].comparisonNetSales, 19.98);
  assert.equal(
    result.items[0].series.reduce(
      (total, point) =>
        total + Math.round((point.comparisonNetSales ?? 0) * 100),
      0,
    ),
    1998,
  );
  assert.equal(result.items[0].series[2].comparisonNetSales, null);
});
test("selectively captured pre-2024 orders do not establish comparable sales history", () => {
  const result = summarize(
    snapshot(
      [
        order("old", "2017-01-01"),
        order("now", "2024-09-01"),
        order("sparse", "2023-09-01"),
      ],
      [],
      { firstOrderDate: "2017-01-01" },
    ),
    parseFilters({ start: "2024-09-01", end: "2024-09-01" }),
  );
  assert.equal(result.comparison, null);
  assert.equal(result.coverage.itemComparisonAvailable, false);
});
test("large charts are bounded and total across chart, variants and order drawer agrees", () => {
  const rows = [order("1", "2024-01-01"), order("2", "2026-09-01")];
  const result = summarize(
    snapshot(
      rows,
      rows.map((row) => item(row.id, row.id, "same")),
    ),
    parseFilters({ start: "2024-01-01", end: "2026-10-01" }),
  );
  assert.ok(result.series.length < 40);
  assert.equal(
    result.series.reduce(
      (sum, point) => sum + Math.round(point.netSales! * 100),
      0,
    ),
    1998,
  );
  assert.equal(result.items.length, 1);
  const drawer = summarizeOrders(
    snapshot(
      rows,
      rows.map((row) => item(row.id, row.id, "same")),
    ),
    result.filters,
    1,
    1,
  );
  assert.equal(drawer.total, result.current.orders);
  assert.equal(drawer.hasMore, true);
  assert.equal(drawer.orders[0].name, "#2");
  assert.equal(
    summarizeOrders(snapshot(rows, []), result.filters, 1, 1, "#1").total,
    1,
  );
});
