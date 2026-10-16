import test from "node:test";
import assert from "node:assert/strict";
import {
  channelSnapshot,
  summarizeChannels,
  summarizeChannelOrders,
} from "./channelReporting";
import { parseFilters } from "./filters";
import {
  summarize,
  type Snapshot,
  type OrderRow,
  type ItemRow,
} from "./summary";
const order = (id: string, date: string, amount: string): OrderRow => ({
  id,
  date,
  name: "#" + id,
  currency: "USD",
  payment_status: "PENDING",
  fulfillment_status: null,
  is_test: false,
  cancelled_at: null,
  taxes_included: false,
  subtotal: amount,
  original_subtotal: amount,
  original_discounts: "0",
  total: amount,
  discounts: "0",
  refunds: "0",
  shipping: "0",
  tax: "0",
  source_name: "web",
  sales_channel: "Online Store",
  tags: [],
  snapshot_id: id,
  source_snapshot_id: id,
});
const snapshot: Snapshot = {
  orders: [
    order("1", "2026-01-02", "100"),
    order("2", "2026-01-02", "200"),
    order("3", "2026-01-02", "50"),
    order("4", "2026-01-01", "90"),
  ],
  items: [],
  firstOrderDate: "2024-01-01",
  lastOrderDate: "2026-02-01",
  updatedAt: null,
  sourceFiltering: true,
  metadataVersioned: true,
};
const classifications = new Map([
  ["1", { channel: "ecomm" as const }],
  ["2", { channel: "wholesale" as const, accountName: "Business" }],
  ["4", { channel: "ecomm" as const }],
]);
const filters = parseFilters({ start: "2026-01-02", end: "2026-01-02" });
test("categories partition sales exactly without changing original calculations or comparison", () => {
  const old = summarize(snapshot, filters),
    result = summarizeChannels(snapshot, filters, classifications);
  assert.deepEqual(result.current, old.current);
  assert.deepEqual(result.comparison, old.comparison);
  assert.equal(result.current.invoiceAdjustmentAdded, undefined);
  assert.equal(result.current.invoiceAdjustmentReversed, undefined);
  for (const row of [...result.sources, ...result.channels!]) {
    assert.equal(row.invoiceAdjustmentAdded, undefined);
    assert.equal(row.invoiceAdjustmentReversed, undefined);
    assert.equal(row.comparisonInvoiceAdjustmentAdded, undefined);
    assert.equal(row.comparisonInvoiceAdjustmentReversed, undefined);
  }
  assert.equal(
    result.channels!.reduce((n, c) => n + c.netSales!, 0),
    result.current.netSales,
  );
  assert.equal(
    result.channels!.reduce((n, c) => n + c.orders, 0),
    result.current.orders,
  );
  assert.equal(
    result.channels!.find((c) => c.channel === "unclassified")!.netSales,
    50,
  );
});
test("category selection filters report and orders but keeps the full category selector breakdown", () => {
  const f = { ...filters, businessChannel: "wholesale" as const };
  const r = summarizeChannels(snapshot, f, classifications);
  assert.equal(r.current.netSales, 200);
  assert.equal(r.channels!.find((c) => c.channel === "ecomm")!.netSales, 100);
  const orders = summarizeChannelOrders(
    snapshot,
    f,
    classifications,
    1,
    20,
    "",
  );
  assert.equal(orders.total, 1);
  assert.equal(orders.orders[0].accountName, "Business");
  assert.equal(orders.orders[0].businessChannel, "wholesale");
});
test("unclassified includes absent classification, and unknown category input is rejected", () => {
  assert.deepEqual(
    channelSnapshot(snapshot, classifications, "unclassified").orders.map(
      (o) => o.id,
    ),
    ["3"],
  );
  assert.throws(() =>
    parseFilters({
      start: "2026-01-01",
      end: "2026-01-02",
      businessChannel: "invalid",
    }),
  );
});

test("an older order reversal follows its category without adding to placed-order count", () => {
  const stamp = "2026-02-01T00:00:00Z";
  const event = (id: string, date: string, total: string) => ({
    sale_id: `gid://shopify/ProductSale/${id}`,
    agreement_id: `gid://shopify/OrderAgreement/${id}`,
    happened_at: `${date}T12:00:00Z`,
    agreement_reason: total.startsWith("-") ? "REFUND" : "ORDER",
    action_type: total.startsWith("-") ? "RETURN" : "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: total.startsWith("-") ? -1 : 1,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: "0.00",
    discount_after_tax: "0.00",
  });
  const rows = snapshot.orders.map((o) => {
    const old = o.id === "1";
    const events = old
      ? [event("101", "2025-12-01", "100"), event("102", "2026-01-02", "-10")]
      : [event(o.id, o.date, o.subtotal!)];
    return {
      ...o,
      date: old ? "2025-12-01" : o.date,
      updated_at: stamp,
      financial_history_version: 1,
      financial_order_updated_at: stamp,
      financial_captured_at: stamp,
      financial_first_event_date: old ? "2025-12-01" : o.date,
      financial_last_event_date: old ? "2026-01-02" : o.date,
      financial_history: {
        version: 1,
        complete: true,
        order_id: o.id,
        order_updated_at: stamp,
        captured_at: stamp,
        event_count: events.length,
        agreement_count: events.length,
        events,
      },
    };
  });
  const data = { ...snapshot, orders: rows, financialAccounting: true };
  const result = summarizeChannels(data, filters, classifications);
  assert.equal(result.current.netSales, 240);
  assert.equal(result.current.orders, 2);
  const retail = result.channels!.find((c) => c.channel === "ecomm")!;
  assert.equal(retail.netSales, -10);
  assert.equal(retail.orders, 0);
  const drawer = summarizeChannelOrders(
    data,
    { ...filters, businessChannel: "ecomm" },
    classifications,
    1,
    20,
    "",
  );
  assert.equal(drawer.orders[0].netSales, -10);
  assert.equal(drawer.orders[0].placedInPeriod, false);
});

test("snapshot item splits retain variant and custom identities and conserve known metrics", () => {
  const line = (
    orderId: string,
    variantId: string | null,
    title = "Coffee",
  ): ItemRow => ({
    order_id: orderId,
    line_id: orderId,
    product_id: variantId ? "coffee" : null,
    variant_id: variantId,
    sku: variantId,
    title,
    variant_title: variantId,
    quantity: 2,
    current_quantity: 2,
    unit_price: "10.00",
    discounted_unit_price: "10.00",
  });
  const data = {
    ...snapshot,
    orders: [
      order("1", "2026-01-02", "20"),
      order("2", "2026-01-02", "20"),
      order("3", "2026-01-02", "20"),
      order("4", "2025-01-02", "20"),
      order("5", "2026-01-02", "20"),
      order("6", "2026-01-02", "20"),
    ],
    items: [
      line("1", "v1"),
      line("2", "v1"),
      line("3", "v2"),
      line("4", "v1"),
      line("5", null, "Custom roast"),
      line("6", null, "Custom blend"),
    ],
  };
  const result = summarizeChannels(data, filters, classifications);
  assert.equal(result.items.length, 4);
  assert.equal(
    result.items.find((item) => item.id === "variant:v1")!.quantity,
    4,
  );
  assert.equal(
    result.items.find((item) => item.id === "variant:v2")!.quantity,
    2,
  );
  assert.equal(
    result.items.filter((item) => item.productId === null).length,
    2,
  );
  for (const item of result.items) {
    assert.equal(item.channels!.length, 5);
    for (const key of [
      "quantity",
      "netSales",
      "comparisonQuantity",
      "comparisonNetSales",
    ] as const) {
      assert.equal(
        item.channels!.reduce((sum, split) => sum + split[key]!, 0),
        item[key],
      );
    }
  }
  const filtered = summarizeChannels(
    data,
    { ...filters, businessChannel: "wholesale" },
    classifications,
  );
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].quantity, 2);
  assert.equal(
    filtered.items[0].channels!.find((row) => row.channel === "ecomm")!
      .quantity,
    2,
  );
});

test("absent current item splits outside saved date coverage remain unavailable", () => {
  const data: Snapshot = {
    ...snapshot,
    orders: [order("1", "2026-01-02", "10")],
    firstOrderDate: "2026-01-02",
    items: [
      {
        order_id: "1",
        line_id: "1",
        product_id: "1",
        variant_id: "1",
        sku: "C",
        title: "Coffee",
        variant_title: null,
        quantity: 1,
        current_quantity: 1,
        unit_price: "10",
        discounted_unit_price: "10",
      },
    ],
  };
  const result = summarizeChannels(
    data,
    parseFilters({ start: "2026-01-01", end: "2026-01-02" }),
    classifications,
  );
  const absent = result.items[0].channels!.find(
    (row) => row.channel === "wholesale",
  )!;
  assert.equal(absent.quantity, null);
  assert.equal(absent.netSales, null);
  assert.equal(absent.comparisonQuantity, null);
  assert.equal(absent.comparisonNetSales, null);
});
