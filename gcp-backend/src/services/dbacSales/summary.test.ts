import test from "node:test";
import assert from "node:assert/strict";
import { lastYear, parseFilters } from "./filters";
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
  assert.equal(result.current.aov, null);
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes("Average order value is unavailable"),
    ),
  );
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
test("draft-origin orders included, tests and cancellations excluded; only current metadata permits source grouping", () => {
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
  assert.equal(source(rows[5], data), "subscriptions");
  assert.equal(
    source(
      order("draft", "2026-09-01", {
        source_name: " SHOPIFY_DRAFT_ORDER ",
        sales_channel: null,
      }),
      data,
    ),
    "draft_orders",
  );
  assert.equal(
    source(
      order("draftShop", "2026-09-01", {
        source_name: "draft_order",
        sales_channel: "Shop",
      }),
      data,
    ),
    "shop",
  );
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
  assert.equal(all.current.orders, 6);
  const subscriptions = summarize(
    data,
    parseFilters({
      start: "2026-09-01",
      end: "2026-09-01",
      source: "subscriptions",
    }),
  );
  assert.equal(subscriptions.current.orders, 3);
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

test("source financial rows and comparison sparklines reconcile to the same eligible Overview cohorts and bins", () => {
  const rows = [
    order("shop1", "2026-07-01", { subtotal: "10.01" }),
    order("shop2", "2026-07-08", { subtotal: "20.01" }),
    order("sub", "2026-08-12", {
      subtotal: "30.01",
      source_name: "294517",
    }),
    order("other", "2026-09-30", {
      subtotal: "40.01",
      source_name: "kiosk",
      sales_channel: "Kiosk",
    }),
    order("shopLY", "2025-07-01", { subtotal: "50.01" }),
    order("subLY", "2025-08-12", {
      subtotal: "20.02",
      source_name: "subscription_contract",
    }),
    order("otherLY", "2025-09-30", {
      subtotal: "29.03",
      source_name: "kiosk",
      sales_channel: "Kiosk",
    }),
    order("draft", "2026-07-01", {
      subtotal: "900.00",
      source_name: "shopify_draft_order",
      sales_channel: null,
    }),
    order("cancel", "2025-07-01", {
      subtotal: "900.00",
      cancelled_at: "2025-07-01",
    }),
  ];
  const result = summarize(
    snapshot(rows, []),
    parseFilters({
      start: "2026-07-01",
      end: "2026-09-30",
      comparison: "yoy",
    }),
  );
  assert.equal(result.current.netSales, 1000.04);
  assert.equal(result.comparison?.netSales, 99.06);
  assert.equal(result.series.length, 14);
  assert.equal(result.sources.length, 4);
  const shop = result.sources.find((row) => row.source === "shop")!;
  assert.deepEqual(
    {
      orders: shop.orders,
      grossSales: shop.grossSales,
      discounts: shop.discounts,
      refunds: shop.refunds,
      netSales: shop.netSales,
      aov: shop.aov,
      comparisonNetSales: shop.comparisonNetSales,
    },
    {
      orders: 2,
      grossSales: 30,
      discounts: 4.02,
      refunds: 6,
      netSales: 30.02,
      aov: null,
      comparisonNetSales: 50.01,
    },
  );
  assert.equal(shop.share, 30.02 / 1000.04);
  assert.equal(shop.comparisonShare, 50.01 / 99.06);
  for (const field of [
    "orders",
    "grossSales",
    "discounts",
    "refunds",
    "netSales",
  ] as const) {
    assert.equal(
      result.sources.reduce(
        (total, row) => total + Math.round(row[field]! * 100),
        0,
      ),
      Math.round(result.current[field]! * 100),
    );
  }
  result.series.forEach((point, index) => {
    assert.equal(
      result.sources.reduce(
        (total, row) => total + Math.round(row.series[index].netSales! * 100),
        0,
      ),
      Math.round(point.netSales! * 100),
    );
    assert.equal(
      result.sources.reduce(
        (total, row) =>
          total + Math.round(row.series[index].comparisonNetSales! * 100),
        0,
      ),
      Math.round(point.comparisonNetSales! * 100),
    );
    for (const row of result.sources) {
      assert.equal(row.series[index].date, point.date);
      assert.equal(row.series[index].comparisonDate, point.comparisonDate);
    }
  });
});

test("source comparisons remain unavailable for unclassified prior metadata even when the All comparison is available", () => {
  const result = summarize(
    snapshot(
      [
        order("now", "2026-09-01"),
        order("before", "2025-09-01", { source_snapshot_id: "old" }),
      ],
      [],
    ),
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
  );
  assert.equal(result.comparison?.netSales, 9.99);
  assert.equal(result.coverage.comparisonAvailable, true);
  assert.equal(
    result.sources.find((row) => row.source === "shop")?.netSales,
    9.99,
  );
  assert.ok(result.sources.every((row) => row.comparisonNetSales === null));
  assert.ok(result.sources.every((row) => row.comparisonShare === null));
  assert.ok(
    result.sources.every((row) =>
      row.series.every((point) => point.comparisonNetSales === null),
    ),
  );
});

test("source rows retain prior-only groups, null unavailable money, and null shares for zero denominators", () => {
  const filters = parseFilters({ start: "2026-09-01", end: "2026-09-01" });
  const result = summarize(
    snapshot(
      [
        order("now", "2026-09-01", { subtotal: "0.00" }),
        order("before", "2025-09-01", {
          source_name: "kiosk",
          sales_channel: "Kiosk",
        }),
      ],
      [],
    ),
    filters,
  );
  const other = result.sources.find((row) => row.source === "other")!;
  assert.equal(other.orders, 0);
  assert.equal(other.netSales, 0);
  assert.equal(other.aov, null);
  assert.equal(other.comparisonNetSales, 9.99);
  assert.equal(other.comparisonShare, 1);
  assert.ok(result.sources.every((row) => row.share === null));

  const unknownMoney = summarize(
    snapshot(
      [
        order("1", "2026-09-01"),
        order("2", "2026-09-01", {
          source_name: "294517",
          currency: "CAD",
        }),
      ],
      [],
      { firstOrderDate: "2026-01-01" },
    ),
    filters,
  );
  for (const row of unknownMoney.sources) {
    assert.equal(row.grossSales, null);
    assert.equal(row.discounts, null);
    assert.equal(row.refunds, null);
    assert.equal(row.netSales, null);
    assert.equal(row.aov, null);
    assert.equal(row.share, null);
    assert.equal(row.comparisonNetSales, null);
    assert.equal(row.comparisonShare, null);
    assert.ok(row.series.every((point) => point.netSales === null));
    assert.ok(row.series.every((point) => point.comparisonNetSales === null));
  }
});

test("order drawer financial amounts preserve captured values and missing evidence without inferring timestamps", () => {
  const result = summarizeOrders(
    snapshot(
      [
        order("known", "2026-09-01", { taxes_included: true }),
        order("missing", "2026-09-01", {
          subtotal: null,
          discounts: null,
          shipping: null,
          tax: null,
          refunds: null,
          total: null,
        }),
      ],
      [],
    ),
    parseFilters({ start: "2026-09-01", end: "2026-09-01" }),
    1,
    50,
  );
  const known = result.orders.find((row) => row.id === "known")!;
  assert.deepEqual(
    {
      date: known.date,
      subtotal: known.subtotal,
      discounts: known.discounts,
      shipping: known.shipping,
      tax: known.tax,
      refunds: known.refunds,
      totalSales: known.totalSales,
      netSales: known.netSales,
    },
    {
      date: "2026-09-01",
      subtotal: 9.99,
      discounts: 2.01,
      shipping: 1,
      tax: 1,
      refunds: 3,
      totalSales: 11.99,
      netSales: null,
    },
  );
  const missing = result.orders.find((row) => row.id === "missing")!;
  for (const field of [
    "subtotal",
    "discounts",
    "shipping",
    "tax",
    "refunds",
    "totalSales",
    "netSales",
  ] as const)
    assert.equal(missing[field], null);
});

test("pending draft-origin orders appear consistently in totals, items, comparison and drawer", () => {
  const rows = [
    order("pending", "2026-09-01", {
      payment_status: "PENDING",
      source_name: "shopify_draft_order",
      sales_channel: null,
    }),
    order("prior", "2025-09-01", {
      payment_status: "PENDING",
      source_name: "draft_order",
      sales_channel: null,
    }),
    order("paid", "2026-09-01", {
      source_name: "shopify_draft_order",
      sales_channel: null,
    }),
    order("cancelled", "2026-09-01", {
      payment_status: "PENDING",
      source_name: "shopify_draft_order",
      cancelled_at: "2026-09-02",
    }),
    order("test", "2026-09-01", {
      payment_status: "PENDING",
      source_name: "shopify_draft_order",
      is_test: true,
    }),
  ];
  const data = snapshot(
    rows,
    rows.map((row) => item(row.id, row.id, "coffee")),
  );
  const filters = parseFilters({
    start: "2026-09-01",
    end: "2026-09-01",
    payments: "pending",
    comparison: "yoy",
  });
  const result = summarize(data, filters);
  assert.equal(result.current.orders, 1);
  assert.equal(result.current.netSales, 9.99);
  assert.equal(result.comparison?.orders, 1);
  assert.equal(result.items[0].quantity, 1);
  assert.equal(result.items[0].netSales, 9.99);
  assert.equal(
    result.sources.find((row) => row.source === "draft_orders")?.orders,
    1,
  );
  const drafts = summarize(data, { ...filters, source: "draft_orders" });
  assert.deepEqual(drafts.current, result.current);
  assert.deepEqual(drafts.comparison, result.comparison);
  assert.deepEqual(drafts.items, result.items);
  const draftSource = drafts.sources.find(
    (row) => row.source === "draft_orders",
  )!;
  assert.equal(draftSource.label, "Draft-created orders");
  assert.equal(draftSource.netSales, 9.99);
  assert.equal(draftSource.comparisonNetSales, 9.99);
  assert.equal(draftSource.share, 1);
  const drawer = summarizeOrders(data, filters, 1, 50);
  assert.equal(drawer.total, 1);
  assert.equal(drawer.orders[0].id, "pending");
  assert.equal(drawer.orders[0].source, "draft_orders");
  assert.deepEqual(
    summarizeOrders(data, { ...filters, source: "draft_orders" }, 1, 50),
    { ...drawer, filters: { ...filters, source: "draft_orders" } },
  );
  for (const source of ["shop", "subscriptions"] as const) {
    assert.equal(summarize(data, { ...filters, source }).current.orders, 0);
  }
  assert.equal(
    summarize(data, { ...filters, payments: ["paid"] }).current.orders,
    1,
  );
  assert.equal(
    summarize(data, { ...filters, payments: ["paid", "pending"] }).current
      .orders,
    2,
  );
});

test("snapshot comparison graphs retain the trailing day of a longer leap-year period", () => {
  for (const [start, end] of [
    ["2025-02-28", "2025-03-01"],
    ["2025-01-01", "2025-12-31"],
    ["2025-01-01", "2026-03-01"],
  ]) {
    const rows = [order("old", lastYear(end)), order("now", end)];
    const result = summarize(
      snapshot(
        rows,
        rows.map((row) => item(row.id, "1", "same")),
      ),
      parseFilters({ start, end, comparison: "yoy" }),
    );
    const sumCents = (values: (number | null)[]) =>
      values.reduce<number>((n, v) => n + Math.round((v ?? 0) * 100), 0);
    assert.equal(sumCents(result.series.map((p) => p.comparisonNetSales)), 999);
    assert.equal(
      sumCents(result.sources[0].series.map((p) => p.comparisonNetSales)),
      999,
    );
    assert.equal(
      sumCents(result.items[0].series.map((p) => p.comparisonNetSales)),
      999,
    );
    assert.equal(
      result.series.at(-1)!.comparisonNetSales,
      result.comparison!.netSales,
    );
  }
});
