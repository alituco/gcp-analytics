import test from "node:test";
import assert from "node:assert/strict";
import { lastYear, parseFilters } from "./filters";
import { financialHistory } from "./financialHistory";
import { summarizeChannels } from "./channelReporting";
import { invoiceFinancialHash, invoiceRecord } from "./invoiceValues";
import { invoiceDateEvidence } from "./reportingDates";
import { buildCustomerOrderReview } from "./customerOrderReview";
import {
  summarize,
  summarizeOrders,
  type OrderRow,
  type Snapshot,
  type ItemRow,
} from "./summary";

const stamp = "2026-10-02T00:00:00Z";
function event(
  id: string,
  date: string,
  total: string,
  changes: Record<string, unknown> = {},
) {
  return {
    sale_id: `gid://shopify/ProductSale/${id}`,
    agreement_id: `gid://shopify/OrderAgreement/${id}`,
    happened_at: `${date}T12:00:00Z`,
    agreement_reason: "ORDER",
    action_type: "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: 1,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: "0.00",
    discount_after_tax: "0.00",
    ...changes,
  };
}
function order(
  id: string,
  date: string,
  events: Record<string, unknown>[],
  changes: Partial<OrderRow> = {},
): OrderRow {
  return {
    id,
    name: `#${id}`,
    date,
    currency: "USD",
    payment_status: "PAID",
    fulfillment_status: "FULFILLED",
    is_test: false,
    cancelled_at: null,
    taxes_included: false,
    subtotal: "999.00",
    total: "999.00",
    discounts: "999.00",
    original_subtotal: "999.00",
    original_discounts: "999.00",
    refunds: "999.00",
    shipping: "999.00",
    tax: "999.00",
    source_name: "web",
    sales_channel: "Online Store",
    tags: null,
    snapshot_id: id,
    source_snapshot_id: id,
    updated_at: stamp,
    financial_history_version: 1,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_first_event_date: events.length
      ? String(events[0].happened_at).slice(0, 10)
      : null,
    financial_last_event_date: events.length
      ? String(events.at(-1)!.happened_at).slice(0, 10)
      : null,
    financial_history: {
      version: 1,
      complete: true,
      order_id: id,
      order_updated_at: stamp,
      captured_at: stamp,
      event_count: events.length,
      agreement_count: new Set(events.map((value) => value.agreement_id)).size,
      events,
    },
    ...changes,
  };
}
function item(id: string, changes: Partial<ItemRow> = {}): ItemRow {
  return {
    order_id: id,
    line_id: "10",
    product_id: "1",
    variant_id: "2",
    sku: "COFFEE",
    title: "Coffee",
    variant_title: null,
    quantity: "999",
    current_quantity: "999",
    unit_price: "999.00",
    discounted_unit_price: "999.00",
    ...changes,
  };
}
function snapshot(
  orders: OrderRow[],
  items: ItemRow[] = orders.map((row) => item(row.id)),
): Snapshot {
  return {
    orders,
    items,
    firstOrderDate: "2024-01-01",
    lastOrderDate: "2026-10-02",
    updatedAt: stamp,
    sourceFiltering: true,
    metadataVersioned: true,
    financialAccounting: true,
  };
}
const filters = (start = "2026-01-01", end = "2026-10-01") =>
  parseFilters({ start, end, comparison: "prior" });

test("financial item channel splits conserve signed units and sales on event dates without merging variants or custom lines", () => {
  const rows = [
    order("1", "2026-08-12", [
      event("11", "2026-08-12", "30.00", { quantity: 3 }),
    ]),
    order("2", "2026-08-13", [
      event("21", "2026-08-13", "20.00", { quantity: 2 }),
    ]),
    order("3", "2026-08-14", [event("31", "2026-08-14", "15.00")]),
    order("4", "2026-08-15", [event("41", "2026-08-15", "40.00")]),
    order("5", "2026-08-16", [event("51", "2026-08-16", "50.00")]),
    order("6", "2025-12-01", [
      event("61", "2025-12-01", "10.00"),
      event("62", "2026-08-17", "-10.00", {
        quantity: -1,
        action_type: "RETURN",
        agreement_reason: "REFUND",
      }),
    ]),
    order("7", "2025-08-12", [event("71", "2025-08-12", "10.00")]),
    order("8", "2025-08-13", [
      event("81", "2025-08-13", "20.00", { quantity: 2 }),
    ]),
  ];
  const items = rows.map((row) => item(row.id));
  items[2] = item("3", { variant_id: "3", variant_title: "Other size" });
  items[3] = item("4", {
    product_id: null,
    variant_id: null,
    sku: null,
    title: "Custom roast",
  });
  items[4] = item("5", {
    product_id: null,
    variant_id: null,
    sku: null,
    title: "Custom blend",
  });
  const classifications = new Map([
    ["1", { channel: "ecomm" as const }],
    ["2", { channel: "wholesale" as const }],
    ["3", { channel: "fh_roasted" as const }],
    ["4", { channel: "cpg" as const }],
    ["6", { channel: "ecomm" as const }],
    ["7", { channel: "ecomm" as const }],
    ["8", { channel: "wholesale" as const }],
  ]);
  const result = summarizeChannels(
    snapshot(rows, items),
    filters("2026-08-01", "2026-08-31"),
    classifications,
  );
  assert.equal(result.items.length, 4);
  const coffee = result.items.find((row) => row.id === "variant:2")!;
  assert.equal(coffee.quantity, 4);
  assert.equal(coffee.netSales, 40);
  assert.equal(coffee.comparisonQuantity, 3);
  assert.equal(coffee.comparisonNetSales, 30);
  assert.equal(
    coffee.channels!.find((row) => row.channel === "ecomm")!.quantity,
    2,
  );
  assert.equal(
    coffee.channels!.find((row) => row.channel === "ecomm")!.netSales,
    20,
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
  assert.equal(
    result.items.reduce((sum, item) => sum + item.quantity!, 0),
    result.current.quantity,
  );
  assert.equal(
    result.items.reduce((sum, item) => sum + item.netSales!, 0),
    result.current.netSales,
  );
});

test("absent channel items preserve incomplete current and last-year histories while unaffected channels remain known", () => {
  const rows = [
    order("1", "2026-08-12", [event("11", "2026-08-12", "10.00")]),
    order("2", "2026-08-13", [], { financial_history: null }),
    order("3", "2025-08-12", [event("31", "2025-08-12", "5.00")]),
    order("4", "2025-08-13", [], { financial_history: null }),
  ];
  const result = summarizeChannels(
    snapshot(rows),
    filters("2026-08-01", "2026-08-31"),
    new Map([
      ["1", { channel: "ecomm" as const }],
      ["2", { channel: "wholesale" as const }],
      ["3", { channel: "ecomm" as const }],
      ["4", { channel: "wholesale" as const }],
    ]),
  );
  const coffee = result.items[0];
  assert.equal(coffee.quantity, null);
  assert.equal(coffee.netSales, null);
  const known = coffee.channels!.find((row) => row.channel === "ecomm")!;
  assert.equal(known.quantity, 1);
  assert.equal(known.netSales, 10);
  assert.equal(known.comparisonQuantity, 1);
  assert.equal(known.comparisonNetSales, 5);
  const unknown = coffee.channels!.find((row) => row.channel === "wholesale")!;
  assert.equal(unknown.quantity, null);
  assert.equal(unknown.netSales, null);
  assert.equal(unknown.comparisonQuantity, null);
  assert.equal(unknown.comparisonNetSales, null);
  assert.equal(
    coffee.channels!.find((row) => row.channel === "cpg")!.quantity,
    0,
  );
});

test("unknown quantities and unavailable currency cannot become absent-channel zeros", () => {
  const rows = [
    order("1", "2026-08-12", [event("11", "2026-08-12", "10.00")]),
    order(
      "2",
      "2026-08-13",
      [event("21", "2026-08-13", "20.00", { quantity: null })],
      { currency: null },
    ),
    order("3", "2025-08-12", [event("31", "2025-08-12", "5.00")]),
    order(
      "4",
      "2025-08-13",
      [event("41", "2025-08-13", "20.00", { quantity: null })],
      { currency: null },
    ),
  ];
  const items = rows.map((row) =>
    item(
      row.id,
      row.id === "2" || row.id === "4" ? { variant_id: "other" } : {},
    ),
  );
  const classifications = new Map([
    ["1", { channel: "ecomm" as const }],
    ["2", { channel: "wholesale" as const }],
    ["3", { channel: "ecomm" as const }],
    ["4", { channel: "wholesale" as const }],
  ]);
  const result = summarizeChannels(
    snapshot(rows, items),
    filters("2026-08-01", "2026-08-31"),
    classifications,
  );
  const absent = result.items
    .find((item) => item.id === "variant:2")!
    .channels!.find((row) => row.channel === "wholesale")!;
  assert.equal(absent.quantity, null);
  assert.equal(absent.netSales, null);
  assert.equal(absent.comparisonQuantity, null);
  assert.equal(absent.comparisonNetSales, null);
  const mixed = rows.map((row) =>
    row.currency === null
      ? {
          ...row,
          currency: "CAD",
          financial_history: {
            ...(row.financial_history as Record<string, unknown>),
            events: (
              row.financial_history as { events: Record<string, unknown>[] }
            ).events.map((event) => ({ ...event, currency: "CAD" })),
          },
        }
      : row,
  );
  const mixedResult = summarizeChannels(
    snapshot(mixed, items),
    filters("2026-08-01", "2026-08-31"),
    classifications,
  );
  assert.equal(mixedResult.currency, null);
  assert.ok(
    mixedResult.items.every((item) =>
      item.channels!.every(
        (row) => row.netSales === null && row.comparisonNetSales === null,
      ),
    ),
  );
});

test("fiscal totals, channel/item comparisons and chart points share the actual prior-year period", () => {
  const rows = [
    order("1", "2026-08-12", [event("1", "2026-08-12", "100.00")]),
    order("2", "2025-08-05", [event("2", "2025-08-05", "50.00")]),
    order("3", "2025-09-02", [event("3", "2025-09-02", "999.00")]),
  ];
  const snap = snapshot(rows);
  snap.fiscalPeriods = [
    {
      key: "2025-P8",
      year: 2025,
      number: 8,
      start: "2025-08-04",
      end: "2025-08-31",
    },
    {
      key: "2026-P8",
      year: 2026,
      number: 8,
      start: "2026-08-10",
      end: "2026-09-06",
    },
  ];
  const f = parseFilters({
    start: "2026-08-10",
    end: "2026-09-06",
    fiscalPeriod: "2026-P8",
    comparison: "yoy",
    dateBasis: "invoice",
  });
  const result = summarizeChannels(
    snap,
    f,
    new Map(rows.map((row) => [row.id, { channel: "wholesale" as const }])),
  );
  assert.equal(result.current.netSales, 100);
  assert.equal(result.comparison?.netSales, 50);
  assert.deepEqual(result.comparisonPeriod, {
    start: "2025-08-04",
    end: "2025-08-31",
  });
  assert.equal(
    result.channels!.find((row) => row.channel === "wholesale")!
      .comparisonNetSales,
    50,
  );
  assert.equal(result.items[0].comparisonNetSales, 50);
  assert.equal(
    result.items[0].channels!.find((row) => row.channel === "wholesale")!
      .comparisonNetSales,
    50,
  );
  assert.equal(
    result.items[0].channels!.find((row) => row.channel === "wholesale")!
      .comparisonQuantity,
    1,
  );
  assert.equal(
    result.series.reduce(
      (sum, point) => sum + (point.comparisonNetSales ?? 0),
      0,
    ),
    50,
  );
  snap.fiscalPeriods = snap.fiscalPeriods.filter(
    (period) => period.year === 2026,
  );
  const missing = summarize(snap, f);
  assert.equal(missing.current.netSales, 100);
  assert.equal(missing.comparison, null);
  assert.equal(missing.comparisonPeriod, null);
  assert.equal(missing.itemComparisonPeriod, null);
  assert.equal(missing.coverage.itemComparisonAvailable, false);
  assert.ok(missing.series.every((point) => point.comparisonNetSales === null));
});

test("quarter-to-date uses one elapsed-day window across totals, items, channels, charts and orders", () => {
  const rows = [
    order("q1", "2026-07-08", [event("901", "2026-07-08", "10.00")]),
    order("q2", "2026-08-12", [
      event("902", "2026-08-12", "20.00", { quantity: 2 }),
    ]),
    order("q3", "2026-08-13", [event("903", "2026-08-13", "999.00")]),
    order("q4", "2025-07-01", [event("904", "2025-07-01", "3.00")]),
    order("q5", "2025-08-06", [
      event("905", "2025-08-06", "5.00", { quantity: 2 }),
    ]),
    order("q6", "2025-08-07", [event("906", "2025-08-07", "999.00")]),
  ];
  const snap = snapshot(rows);
  snap.fiscalPeriods = [
    {
      key: "2025-P7",
      year: 2025,
      number: 7,
      start: "2025-06-30",
      end: "2025-08-03",
    },
    {
      key: "2025-P8",
      year: 2025,
      number: 8,
      start: "2025-08-04",
      end: "2025-08-31",
    },
    {
      key: "2025-P9",
      year: 2025,
      number: 9,
      start: "2025-09-01",
      end: "2025-09-28",
    },
    {
      key: "2026-P7",
      year: 2026,
      number: 7,
      start: "2026-07-06",
      end: "2026-08-09",
    },
    {
      key: "2026-P8",
      year: 2026,
      number: 8,
      start: "2026-08-10",
      end: "2026-09-06",
    },
    {
      key: "2026-P9",
      year: 2026,
      number: 9,
      start: "2026-09-07",
      end: "2026-10-04",
    },
  ];
  const f = parseFilters({
    start: "2026-07-06",
    end: "2026-08-12",
    fiscalPeriod: "2026-P8",
    fiscalHorizon: "quarter",
  });
  const result = summarizeChannels(
    snap,
    f,
    new Map(rows.map((row) => [row.id, { channel: "wholesale" as const }])),
  );
  assert.equal(result.filters.fiscalHorizon, "quarter");
  assert.equal(result.current.netSales, 30);
  assert.equal(result.current.orders, 2);
  assert.equal(result.comparison?.netSales, 8);
  assert.deepEqual(result.comparisonPeriod, {
    start: "2025-06-30",
    end: "2025-08-06",
  });
  assert.deepEqual(result.itemComparisonPeriod, result.comparisonPeriod);
  assert.equal(result.items[0].quantity, 3);
  assert.equal(result.items[0].netSales, 30);
  assert.equal(result.items[0].comparisonQuantity, 3);
  assert.equal(result.items[0].comparisonNetSales, 8);
  assert.equal(
    result.channels!.find((row) => row.channel === "wholesale")!
      .comparisonNetSales,
    8,
  );
  assert.equal(
    result.items[0].channels!.find((row) => row.channel === "wholesale")!
      .comparisonQuantity,
    3,
  );
  assert.equal(
    result.series.reduce(
      (sum, point) => sum + (point.comparisonNetSales ?? 0),
      0,
    ),
    8,
  );
  assert.equal(
    result.items[0].series.reduce(
      (sum, point) => sum + (point.comparisonQuantity ?? 0),
      0,
    ),
    3,
  );
  const orders = summarizeOrders(snap, f, 1, 100);
  assert.equal(orders.filters.fiscalHorizon, "quarter");
  assert.deepEqual(orders.orders.map((row) => row.id).sort(), ["q1", "q2"]);
});

test("a full five-week comparison retains its extra week in chart and channel totals", () => {
  const rows = [
    order("1", "2026-08-12", [event("1", "2026-08-12", "100.00")]),
    order("2", "2026-07-06", [event("2", "2026-07-06", "10.00")]),
    order("3", "2026-08-09", [event("3", "2026-08-09", "20.00")]),
  ];
  const snap = snapshot(rows);
  snap.fiscalPeriods = [
    {
      key: "2026-P7",
      year: 2026,
      number: 7,
      start: "2026-07-06",
      end: "2026-08-09",
    },
    {
      key: "2026-P8",
      year: 2026,
      number: 8,
      start: "2026-08-10",
      end: "2026-09-06",
    },
  ];
  const f = parseFilters({
    start: "2026-08-10",
    end: "2026-09-06",
    fiscalPeriod: "2026-P8",
    comparison: "prior",
  });
  const report = summarizeChannels(
    snap,
    f,
    new Map(rows.map((row) => [row.id, { channel: "wholesale" as const }])),
  );
  assert.equal(report.comparison?.netSales, 30);
  assert.equal(
    report.series.reduce(
      (sum, point) => sum + (point.comparisonNetSales ?? 0),
      0,
    ),
    30,
  );
  assert.equal(
    report
      .channels!.find((row) => row.channel === "wholesale")!
      .series.reduce((sum, point) => sum + (point.comparisonNetSales ?? 0), 0),
    30,
  );
  assert.equal(report.current.netSales, 100);
});

test("invoice dates move initial sales across months without moving later reversals or mutating history", () => {
  const row = order("1", "2026-07-21", [
    event("1", "2026-07-21", "100.00"),
    event("2", "2026-09-05", "-20.00", {
      agreement_reason: "REFUND",
      action_type: "RETURN",
      quantity: 1,
    }),
  ]);
  row.invoice_reporting = {
    dateEvidence: {
      version: 1,
      orderId: row.id,
      date: "2026-08-21",
      basis: "invoice",
      source: "workbook:test",
      sourceRow: 2,
    },
  };
  const snap = snapshot([row]);
  const before = JSON.stringify(snap);
  const aug = {
    ...filters("2026-08-01", "2026-08-31"),
    dateBasis: "invoice" as const,
  };
  const inv = summarize(snap, aug);
  assert.equal(inv.current.netSales, 100);
  assert.equal(inv.current.orders, 1);
  assert.equal(inv.current.quantity, 1);
  assert.equal(inv.items[0].netSales, 100);
  assert.equal(
    inv.series.reduce((sum, point) => sum + point.netSales!, 0),
    100,
  );
  assert.equal(inv.coverage.invoiceDateFallbackOrders, 0);
  assert.equal(
    summarize(snap, { ...aug, dateBasis: "sales" }).current.netSales,
    0,
  );
  assert.equal(
    summarize(snap, { ...aug, start: "2026-07-01", end: "2026-07-31" }).current
      .netSales,
    0,
  );
  const sept = summarize(snap, {
    ...aug,
    start: "2026-09-01",
    end: "2026-09-30",
  });
  assert.equal(sept.current.netSales, -20);
  assert.equal(sept.current.orders, 0);
  const drawer = summarizeOrders(snap, aug, 1, 10, "#1");
  assert.equal(drawer.orders[0].date, "2026-07-21");
  assert.equal(drawer.orders[0].reportingDate, "2026-08-21");
  assert.equal(drawer.orders[0].netSales, 100);
  assert.equal(drawer.orders[0].placedInPeriod, true);
  assert.equal(JSON.stringify(snap), before);
});

test("invoice date fallbacks stay visible, validate identity, and comparisons use the same basis", () => {
  const current = order("1", "2026-07-21", [
    event("1", "2026-07-21", "100.00"),
  ]);
  const prior = order("2", "2025-07-21", [event("2", "2025-07-21", "50.00")]);
  for (const [row, date] of [
    [current, "2026-08-21"],
    [prior, "2025-08-21"],
  ] as const)
    row.invoice_reporting = {
      dateEvidence: {
        version: 1,
        orderId: row.id,
        date,
        basis: "invoice",
        source: "workbook:test",
        sourceRow: 2,
      },
    };
  const fallback = order("3", "2026-08-20", [
    event("3", "2026-08-20", "25.00"),
  ]);
  fallback.invoice_reporting = {
    dateEvidence: {
      version: 1,
      orderId: "another-order",
      date: "2026-09-10",
      basis: "invoice",
      source: "workbook:test",
      sourceRow: 2,
    },
  };
  assert.equal(invoiceDateEvidence(fallback), null);
  const snap = snapshot([current, prior, fallback]);
  const f = {
    ...filters("2026-08-01", "2026-08-31"),
    dateBasis: "invoice" as const,
    comparison: "yoy" as const,
  };
  const result = summarizeChannels(
    snap,
    f,
    new Map(
      snap.orders.map((row) => [row.id, { channel: "wholesale" as const }]),
    ),
  );
  assert.equal(result.current.netSales, 125);
  assert.equal(result.comparison!.netSales, 50);
  assert.equal(result.channels![1].comparisonNetSales, 50);
  assert.equal(result.coverage.invoiceDateFallbackOrders, 1);
  assert.equal(result.current.orders, 2);
  const fullInvoice = summarize(snap, {
    ...f,
    start: "2025-01-01",
    end: "2026-09-30",
  });
  const fullSales = summarize(snap, {
    ...f,
    start: "2025-01-01",
    end: "2026-09-30",
    dateBasis: "sales",
  });
  assert.equal(fullInvoice.current.netSales, fullSales.current.netSales);
});

function withInvoiceFreight(row: OrderRow, freight: string, date = row.date) {
  return {
    ...row,
    invoice_reporting: {
      version: 1,
      orderId: row.id,
      currency: "USD",
      freight,
      freightDate: date,
      financialHash: invoiceFinancialHash(row),
      source: "workbook:test",
      sourceRow: 2,
    },
  };
}

test("invoice values recover only fully discounted FH merchandise and use audited freight without changing Shopify sales", () => {
  const free = withInvoiceFreight(
    order("1", "2026-02-01", [
      event("1", "2026-02-01", "0.00", { discount_before_tax: "500.00" }),
      event("2", "2026-02-01", "0.00", {
        line_type: "SHIPPING",
        line_item_id: null,
        quantity: null,
        discount_before_tax: "70.00",
      }),
    ]),
    "15.82",
  );
  const paid = withInvoiceFreight(
    order("2", "2026-02-01", [event("3", "2026-02-01", "300.00")]),
    "20.00",
  );
  const retail = order("3", "2026-02-01", [
    event("4", "2026-02-01", "0.00", { discount_before_tax: "100.00" }),
  ]);
  const partial = withInvoiceFreight(
    order("4", "2026-02-01", [
      event("5", "2026-02-01", "80.00", { discount_before_tax: "20.00" }),
    ]),
    "0.00",
  );
  const classifications = new Map([
    ["1", { channel: "fh_roasted" as const }],
    ["2", { channel: "fh_roasted" as const }],
    ["3", { channel: "ecomm" as const }],
    ["4", { channel: "fh_roasted" as const }],
  ]);
  const data = {
    ...snapshot([free, paid, retail, partial]),
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
  };
  const before = structuredClone(data.orders);
  const result = summarizeChannels(
    data,
    filters("2026-02-01", "2026-02-01"),
    classifications,
  );
  assert.equal(result.current.netSales, 380);
  assert.equal(result.current.discounts, 620);
  assert.equal(result.current.shipping, 0);
  assert.equal(result.current.aov, 220);
  assert.equal(result.current.invoiceSales, 880);
  assert.equal(result.current.invoiceAdjustment, 500);
  assert.equal(result.items[0].netSales, 380);
  assert.equal(
    result.items[0].channels!.find((row) => row.channel === "fh_roasted")!
      .netSales,
    380,
    "item sales retain Shopify net without allocating the order pricing adjustment",
  );
  assert.equal(result.current.invoiceFreight, 35.82);
  assert.equal(result.current.missingFreightOrders, 0);
  assert.equal(result.series[0].invoiceSales, 880);
  assert.equal(
    result.sources.find((row) => row.source === "shop")!.invoiceFreight,
    35.82,
  );
  assert.equal(
    result.channels!.find((row) => row.channel === "ecomm")!.invoiceSales,
    0,
  );
  assert.equal(
    result.channels!.reduce((sum, row) => sum + row.invoiceSales!, 0),
    result.current.invoiceSales,
  );
  assert.deepEqual(data.orders, before);
});

test("sales-date FH recovery is consistent across totals, comparisons, charts, sources and orders", () => {
  const recovered = withInvoiceFreight(
    order("1", "2026-08-12", [
      event("1", "2026-08-12", "0.00", { discount_before_tax: "500.00" }),
      event("2", "2026-08-13", "0.00", {
        action_type: "RETURN",
        agreement_reason: "REFUND",
        quantity: -1,
        discount_before_tax: "-50.00",
      }),
    ]),
    "99.00",
  );
  const partial = order("2", "2026-08-12", [
    event("3", "2026-08-12", "80.00", { discount_before_tax: "20.00" }),
  ]);
  const retail = order("3", "2026-08-12", [
    event("4", "2026-08-12", "0.00", { discount_before_tax: "100.00" }),
  ]);
  const missingPrice = order("4", "2026-08-14", [
    event("5", "2026-08-14", "0.00"),
    event("6", "2026-08-14", "24.98", { line_type: "SHIPPING" }),
  ]);
  const previous = order("5", "2025-08-06", [
    event("7", "2025-08-06", "0.00", { discount_before_tax: "200.00" }),
    event("8", "2025-08-07", "0.00", {
      action_type: "RETURN",
      agreement_reason: "REFUND",
      quantity: -1,
      discount_before_tax: "-20.00",
    }),
  ]);
  const previousMissingPrice = order("6", "2025-08-08", [
    event("9", "2025-08-08", "0.00"),
    event("10", "2025-08-08", "25.00", { line_type: "SHIPPING" }),
  ]);
  const rows = [
    recovered,
    partial,
    retail,
    missingPrice,
    previous,
    previousMissingPrice,
  ];
  const classifications = new Map(
    rows.map((row) => [
      row.id,
      {
        channel: row === retail ? ("ecomm" as const) : ("fh_roasted" as const),
      },
    ]),
  );
  const data = {
    ...snapshot(rows),
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
    fiscalPeriods: [
      {
        key: "2025-P8",
        year: 2025,
        number: 8,
        start: "2025-08-04",
        end: "2025-08-31",
      },
      {
        key: "2026-P8",
        year: 2026,
        number: 8,
        start: "2026-08-10",
        end: "2026-09-06",
      },
    ],
  };
  const f = parseFilters({
    start: "2026-08-10",
    end: "2026-09-06",
    fiscalPeriod: "2026-P8",
    comparison: "yoy",
    dateBasis: "sales",
  });
  const result = summarizeChannels(data, f, classifications);
  assert.equal(result.current.netSales, 80);
  assert.equal(result.current.shipping, 24.98);
  assert.equal(result.current.invoiceAdjustment, 450);
  assert.equal(result.current.invoiceAdjustmentAdded, 500);
  assert.equal(result.current.invoiceAdjustmentReversed, 50);
  assert.equal(result.current.missingInvoiceOrders, 1);
  assert.equal(result.comparison!.invoiceAdjustment, 180);
  assert.equal(result.comparison!.invoiceAdjustmentAdded, 200);
  assert.equal(result.comparison!.invoiceAdjustmentReversed, 20);
  assert.equal(result.comparison!.missingInvoiceOrders, 1);
  // Missing original prices do not erase the known recovery; external freight
  // remains a separate field and cannot leak into the Shopify shipping value.
  assert.equal(result.current.invoiceSales, null);
  assert.equal(
    result.series.find((p) => p.date === "2026-08-12")!.invoiceAdjustment,
    500,
  );
  assert.equal(
    result.series.find((p) => p.date === "2026-08-13")!.invoiceAdjustment,
    -50,
  );
  assert.equal(
    result.series.find((p) => p.date === "2026-08-14")!.missingInvoiceOrders,
    1,
  );
  for (const series of [
    result.series,
    result.sources.find((s) => s.source === "shop")!.series,
  ]) {
    assert.equal(
      series.reduce((sum, p) => sum + (p.invoiceAdjustment ?? 0), 0),
      450,
    );
    assert.equal(
      series.reduce((sum, p) => sum + (p.comparisonInvoiceAdjustment ?? 0), 0),
      180,
    );
  }
  const fh = result.channels!.find((c) => c.channel === "fh_roasted")!;
  const shop = result.sources.find((s) => s.source === "shop")!;
  for (const grouping of [fh, shop]) {
    assert.equal(grouping.invoiceAdjustment, 450);
    assert.equal(grouping.invoiceAdjustmentAdded, 500);
    assert.equal(grouping.invoiceAdjustmentReversed, 50);
    assert.equal(grouping.missingInvoiceOrders, 1);
    assert.equal(grouping.comparisonInvoiceAdjustment, 180);
    assert.equal(grouping.comparisonInvoiceAdjustmentAdded, 200);
    assert.equal(grouping.comparisonInvoiceAdjustmentReversed, 20);
    assert.equal(grouping.comparisonMissingInvoiceOrders, 1);
    assert.equal(
      grouping.series.reduce((sum, p) => sum + (p.invoiceAdjustment ?? 0), 0),
      450,
    );
    assert.equal(
      grouping.series.reduce(
        (sum, p) => sum + (p.comparisonInvoiceAdjustment ?? 0),
        0,
      ),
      180,
    );
  }
  assert.equal(
    result.channels!.find((c) => c.channel === "ecomm")!.invoiceAdjustment,
    0,
  );
  const orders = summarizeOrders(data, f, 1, 25).orders;
  assert.equal(
    orders.find((o) => o.id === recovered.id)!.invoiceAdjustment,
    450,
  );
  assert.equal(orders.find((o) => o.id === partial.id)!.invoiceAdjustment, 0);
  assert.equal(orders.find((o) => o.id === partial.id)!.netSales, 80);
  assert.equal(
    orders.find((o) => o.id === missingPrice.id)!.invoiceAdjustment,
    0,
  );
  assert.equal(
    orders.find((o) => o.id === missingPrice.id)!.missingInvoiceOrders,
    1,
  );

  const filtered = summarizeChannels(
    data,
    { ...f, businessChannel: "fh_roasted" },
    classifications,
  );
  assert.equal(filtered.current.invoiceAdjustment, fh.invoiceAdjustment);
  assert.equal(
    filtered.comparison!.invoiceAdjustment,
    fh.comparisonInvoiceAdjustment,
  );
});

test("same-range discounted cancellations retain gross restoration and its reversal separately", () => {
  const rows = [
    order("1", "2026-09-10", [
      event("901", "2026-09-10", "0.00", { discount_before_tax: "4043.83" }),
    ]),
    order(
      "44996",
      "2026-09-10",
      [
        event("902", "2026-09-10", "0.00", { discount_before_tax: "179.98" }),
        event("903", "2026-09-11", "0.00", {
          action_type: "RETURN",
          agreement_reason: "REFUND",
          quantity: -1,
          discount_before_tax: "-179.98",
        }),
      ],
      { cancelled_at: "2026-09-11T12:00:00Z" },
    ),
  ];
  const classifications = new Map(
    rows.map((row) => [row.id, { channel: "fh_roasted" as const }]),
  );
  const data = {
    ...snapshot(rows),
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
  };
  const f = filters("2026-09-10", "2026-09-11");
  const result = summarizeChannels(data, f, classifications);
  assert.equal(result.current.grossSales, 4223.81);
  assert.equal(result.current.discounts, 4223.81);
  assert.equal(result.current.refunds, 0);
  assert.equal(result.current.netSales, 0);
  for (const grouping of [
    result.current,
    result.channels!.find((c) => c.channel === "fh_roasted")!,
    result.sources.find((s) => s.source === "shop")!,
  ]) {
    assert.equal(grouping.invoiceAdjustmentAdded, 4223.81);
    assert.equal(grouping.invoiceAdjustmentReversed, 179.98);
    assert.equal(grouping.invoiceAdjustment, 4043.83);
    assert.equal(
      Math.round(grouping.invoiceAdjustmentAdded! * 100) -
        Math.round(grouping.invoiceAdjustmentReversed! * 100),
      Math.round(grouping.invoiceAdjustment! * 100),
    );
  }
  const cancelled = summarizeOrders(data, f, 1, 25).orders.find(
    (o) => o.id === "44996",
  )!;
  assert.equal(cancelled.invoiceAdjustmentAdded, 179.98);
  assert.equal(cancelled.invoiceAdjustmentReversed, 179.98);
  assert.equal(cancelled.invoiceAdjustment, 0);
  const receipt = buildCustomerOrderReview(
    rows[1],
    [],
    classifications.get("44996"),
    [],
  ).order;
  assert.equal(receipt.invoiceAdjustmentAdded, 179.98);
  assert.equal(receipt.invoiceAdjustmentReversed, 179.98);
  assert.equal(receipt.currentAdjustment, 0);
  const returned = summarizeChannels(
    data,
    filters("2026-09-11", "2026-09-11"),
    classifications,
  );
  assert.equal(returned.current.invoiceAdjustmentAdded, 0);
  assert.equal(returned.current.invoiceAdjustmentReversed, 179.98);
  assert.equal(returned.current.invoiceAdjustment, -179.98);
  assert.equal(returned.current.orders, 0);
  assert.equal(returned.current.refunds, 0);
});

test("signed product edits split by contribution direction rather than return action", () => {
  const row = order("1", "2026-09-10", [
    event("901", "2026-09-10", "0.00", { discount_before_tax: "100.00" }),
    event("902", "2026-09-11", "0.00", {
      action_type: "UPDATE",
      agreement_reason: "ORDER_EDIT",
      discount_before_tax: "-20.00",
      quantity: -1,
    }),
    event("903", "2026-09-11", "0.00", {
      action_type: "UPDATE",
      agreement_reason: "ORDER_EDIT",
      discount_before_tax: "5.00",
    }),
  ]);
  const data = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[row.id, { channel: "fh_roasted" }]]),
  };
  const result = summarize(data, filters("2026-09-10", "2026-09-11"));
  assert.equal(result.current.invoiceAdjustmentAdded, 105);
  assert.equal(result.current.invoiceAdjustmentReversed, 20);
  assert.equal(result.current.invoiceAdjustment, 85);
  assert.equal(result.current.refunds, 0);
  assert.equal(result.current.discounts, 85);
});

test("pricing adjustment directions stay unavailable with incomplete history or mixed currency", () => {
  const row = order("1", "2026-09-10", [
    event("901", "2026-09-10", "0.00", { discount_before_tax: "100.00" }),
  ]);
  const incomplete = { ...row, financial_history: null };
  const cad = order(
    "2",
    "2026-09-10",
    [
      event("902", "2026-09-10", "0.00", {
        currency: "CAD",
        discount_before_tax: "50.00",
      }),
    ],
    { currency: "CAD" },
  );
  for (const rows of [[incomplete], [row, cad]]) {
    const classifications = new Map(
      rows.map((o) => [o.id, { channel: "fh_roasted" as const }]),
    );
    const result = summarizeChannels(
      {
        ...snapshot(rows),
        invoiceReportingAvailable: true,
        invoiceChannels: classifications,
      },
      filters("2026-09-10", "2026-09-10"),
      classifications,
    );
    for (const grouping of [
      result.current,
      result.channels!.find((c) => c.channel === "fh_roasted")!,
      result.sources.find((s) => s.source === "shop")!,
    ]) {
      assert.equal(grouping.invoiceAdjustment, null);
      assert.equal(grouping.invoiceAdjustmentAdded, null);
      assert.equal(grouping.invoiceAdjustmentReversed, null);
    }
  }
});

test("invoice returns reverse recovered merchandise; external freight uses its own recorded date", () => {
  const row = withInvoiceFreight(
    order("1", "2026-02-01", [
      event("1", "2026-02-01", "0.00", { discount_before_tax: "500.00" }),
      event("2", "2026-02-03", "0.00", {
        action_type: "RETURN",
        agreement_reason: "REFUND",
        quantity: -1,
        discount_before_tax: "-50.00",
      }),
    ]),
    "15.00",
    "2026-02-02",
  );
  const data = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([["1", { channel: "fh_roasted" }]]),
  };
  const freightOnly = summarize(data, filters("2026-02-02", "2026-02-02"));
  assert.equal(freightOnly.current.invoiceSales, 0);
  assert.equal(freightOnly.current.invoiceFreight, 15);
  assert.equal(freightOnly.current.orders, 0);
  assert.equal(
    summarizeOrders(data, filters("2026-02-02", "2026-02-02"), 1, 25).orders[0]
      .invoiceFreight,
    15,
  );
  const returned = summarize(data, filters("2026-02-03", "2026-02-03"));
  assert.equal(returned.current.invoiceSales, -50);
  assert.equal(returned.current.invoiceAdjustmentAdded, 0);
  assert.equal(returned.current.invoiceAdjustmentReversed, 50);
  assert.equal(returned.current.netSales, 0);
  assert.equal(returned.current.invoiceFreight, 0);
  assert.equal(returned.comparison?.invoiceFreight, 15);
  assert.equal(returned.series[0].comparisonInvoiceFreight, 15);
});

test("unknown freight, missing prices and changed invoice evidence remain explicit rather than zero", () => {
  const zeroPrice = order("1", "2026-02-01", [
    event("1", "2026-02-01", "0.00"),
    event("2", "2026-02-01", "0.00", {
      line_type: "SHIPPING",
      discount_before_tax: "20.00",
    }),
  ]);
  const data = {
    ...snapshot([zeroPrice]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([["1", { channel: "fh_roasted" }]]),
  };
  const missing = summarize(data, filters("2026-02-01", "2026-02-01"));
  assert.equal(missing.current.netSales, 0);
  assert.equal(missing.current.invoiceSales, null);
  assert.equal(missing.current.invoiceFreight, null);
  assert.equal(missing.current.missingInvoiceOrders, 1);
  assert.equal(missing.current.missingFreightOrders, 1);
  const captured = withInvoiceFreight(zeroPrice, "0.00");
  assert(invoiceRecord(captured));
  assert(invoiceRecord({ ...captured, updated_at: "2026-10-03T00:00:00Z" }));
  const changed = {
    ...captured,
    financial_history: {
      ...(captured.financial_history as object),
      events: [event("1", "2026-02-01", "25.00")],
    },
  };
  assert.equal(invoiceRecord(changed), null);
  assert.equal(invoiceRecord({ ...captured, id: "2" }), null);
  assert.equal(invoiceRecord({ ...captured, currency: "CAD" }), null);
  const malformed = {
    ...captured,
    financial_history: {
      ...(captured.financial_history as object),
      events: [null],
    },
  };
  assert.equal(invoiceRecord(malformed), null);
  const unavailable = summarize(
    { ...data, orders: [malformed] },
    filters("2026-02-01", "2026-02-01"),
  );
  assert.equal(unavailable.current.invoiceSales, null);
  assert.equal(unavailable.current.invoiceFreight, null);
  assert.equal(unavailable.coverage.financialComplete, false);
});

test("zero-value FH orders retain their count without blocking fiscal invoice comparisons", () => {
  const free = order("36248", "2025-08-20", [event("1", "2025-08-20", "0.00")]);
  const paid = order("36135", "2025-08-16", [
    event("2", "2025-08-16", "92.66"),
    event("3", "2025-08-16", "0.00", { line_type: "SHIPPING" }),
  ]);
  const current = withInvoiceFreight(
    order("4", "2026-08-20", [event("4", "2026-08-20", "100.00")]),
    "10.00",
  );
  const data = snapshot([free, paid, current]);
  data.invoiceReportingAvailable = true;
  const classifications = new Map(
    data.orders.map((o) => [o.id, { channel: "fh_roasted" as const }]),
  );
  data.invoiceChannels = classifications;
  data.fiscalPeriods = [
    {
      key: "2025-P8",
      year: 2025,
      number: 8,
      start: "2025-08-04",
      end: "2025-08-31",
    },
    {
      key: "2026-P8",
      year: 2026,
      number: 8,
      start: "2026-08-10",
      end: "2026-09-06",
    },
  ];
  const f = parseFilters({
    start: "2026-08-10",
    end: "2026-09-06",
    fiscalPeriod: "2026-P8",
    comparison: "yoy",
    dateBasis: "invoice",
  });
  const result = summarizeChannels(data, f, classifications);
  assert.equal(result.current.invoiceSales, 100);
  assert.equal(result.current.invoiceFreight, 10);
  assert.equal(result.comparison!.orders, 2);
  assert.equal(result.comparison!.invoiceSales, 92.66);
  assert.equal(result.comparison!.invoiceFreight, 0);
  assert.equal(result.comparison!.missingInvoiceOrders, 0);
  assert.equal(result.comparison!.missingFreightOrders, 0);
  const channel = result.channels!.find((c) => c.channel === "fh_roasted")!;
  assert.equal(channel.comparisonInvoiceSales, 92.66);
  assert.equal(channel.comparisonInvoiceFreight, 0);
  const oldFilters = filters("2025-08-04", "2025-08-31");
  const freeRow = summarizeOrders(data, oldFilters, 1, 25).orders.find(
    (o) => o.id === free.id,
  )!;
  assert.equal(freeRow.invoiceSales, 0);
  assert.equal(freeRow.invoiceFreight, 0);
  const stale = {
    ...data,
    orders: [{ ...free, updated_at: "2026-10-03T00:00:00Z" }],
  };
  assert.equal(summarize(stale, oldFilters).current.invoiceSales, null);
});

test("shipping-only FH orders still require merchandise prices, including after a shipping refund", () => {
  const row = order("1", "2026-02-01", [
    event("1", "2026-02-01", "0.00"),
    event("2", "2026-02-01", "24.98", { line_type: "SHIPPING" }),
    event("3", "2026-02-02", "-24.98", {
      line_type: "SHIPPING",
      action_type: "RETURN",
      agreement_reason: "REFUND",
    }),
  ]);
  const data = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[row.id, { channel: "fh_roasted" }]]),
  };
  for (const end of ["2026-02-01", "2026-02-02"]) {
    const result = summarize(data, filters("2026-02-01", end));
    assert.equal(result.current.invoiceSales, null);
    assert.equal(result.current.missingInvoiceOrders, 1);
    assert.equal(
      result.current.invoiceFreight,
      end === "2026-02-01" ? 24.98 : 0,
    );
  }
});

test("reviewed workbook exclusions affect invoice mode totals, comparisons, items and paginated orders only", () => {
  const rows = [
    order("1", "2026-07-01", [event("1", "2026-07-01", "100.00")]),
    order("2", "2026-07-24", [event("2", "2026-07-24", "5292.00")]),
    order("3", "2025-07-01", [event("3", "2025-07-01", "50.00")]),
    order("4", "2025-07-24", [event("4", "2025-07-24", "20.00")]),
    order("5", "2026-10-03", [event("5", "2026-10-03", "75.00")]),
  ];
  for (const row of [rows[1], rows[3]])
    row.invoice_reporting = {
      workbookExclusion: {
        version: 1,
        orderId: row.id,
        customerId: "gid://shopify/Customer/456",
        channel: "cpg",
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2025-01-01",
        cutoff: "2026-10-02",
        reportingDate: row.date,
        source: `workbook:${"a".repeat(64)}`,
      },
    };
  const classifications = new Map(
    rows.map((o) => [
      o.id,
      { channel: "cpg" as const, customerId: "gid://shopify/Customer/456" },
    ]),
  );
  const data = {
    ...snapshot(rows),
    invoiceChannels: classifications,
    invoiceReportingAvailable: true,
  };
  const before = structuredClone(data);
  const f = parseFilters({
    start: "2026-07-01",
    end: "2026-07-31",
    comparison: "yoy",
    dateBasis: "invoice",
  });
  const regular = summarizeChannels(data, f, classifications);
  assert.equal(regular.current.orders, 2);
  assert.equal(regular.current.invoiceSales, 5392);
  assert.equal(regular.comparison!.invoiceSales, 70);
  const historicalSales = {
    ...f,
    dateBasis: "sales" as const,
    workbookHistory: true,
  };
  const historical = summarizeChannels(data, historicalSales, classifications);
  assert.equal(historical.current.netSales, 100);
  assert.equal(historical.comparison!.netSales, 50);
  assert.equal(historical.current.orders, 1);
  assert.equal(
    historical.items[0].channels!.find((row) => row.channel === "cpg")!
      .quantity,
    1,
  );
  assert.equal(
    historical.items[0].channels!.find((row) => row.channel === "cpg")!
      .netSales,
    100,
  );
  assert.equal(
    historical.items[0].channels!.find((row) => row.channel === "cpg")!
      .comparisonNetSales,
    50,
  );
  assert.equal(
    historical.series.reduce((n, p) => n + p.netSales!, 0),
    100,
  );
  assert.equal(
    summarizeOrders(data, historicalSales, 1, 25, "#2").orders.length,
    0,
  );
  assert.equal(
    summarize(data, {
      ...historicalSales,
      start: "2026-10-03",
      end: "2026-10-03",
    }).current.netSales,
    75,
  );
  const invoice = { ...f, invoiceValues: true };
  const result = summarizeChannels(data, invoice, classifications);
  assert.equal(result.current.orders, 1);
  assert.equal(result.current.invoiceSales, 100);
  assert.equal(result.comparison!.invoiceSales, 50);
  assert.equal(
    result.channels!.find((c) => c.channel === "cpg")!.invoiceSales,
    100,
  );
  assert.equal(
    result.items.reduce((s, item) => s + item.netSales!, 0),
    100,
  );
  assert.equal(
    result.series.reduce((s, p) => s + p.invoiceSales!, 0),
    100,
  );
  assert.equal(summarizeOrders(data, invoice, 1, 1).orders[0].id, "1");
  assert.equal(summarizeOrders(data, invoice, 1, 25, "#2").orders.length, 0);
  assert.equal(summarizeOrders(data, f, 1, 25, "#2").orders.length, 1);
  assert.equal(
    summarize(data, { ...invoice, start: "2026-10-03", end: "2026-10-03" })
      .current.invoiceSales,
    75,
  );
  assert.deepEqual(data, before);
});

test("a later captured merchandise price resolves the initial zero without moving its revenue", () => {
  const row = order("38629", "2025-12-10", [
    event("1", "2025-12-10", "0.00"),
    event("2", "2026-01-10", "218.97", {
      agreement_reason: "ORDER_EDIT",
      action_type: "UPDATE",
    }),
    event("3", "2026-01-10", "0.00", {
      line_type: "SHIPPING",
      agreement_reason: "ORDER_EDIT",
    }),
  ]);
  const data = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[row.id, { channel: "fh_roasted" }]]),
  };
  const before = summarize(data, filters("2025-12-01", "2025-12-31"));
  const after = summarize(data, filters("2026-01-01", "2026-01-31"));
  assert.equal(before.current.invoiceSales, 0);
  assert.equal(after.current.invoiceSales, 218.97);
  assert.equal(before.current.missingInvoiceOrders, 0);
  assert.equal(after.current.missingInvoiceOrders, 0);
});

test("freight follows shipping-event dates and channels, net of reversals and excluding shipping tax", () => {
  const shipping = {
    line_type: "SHIPPING",
    line_item_id: null,
    quantity: null,
  };
  const data = snapshot([
    order("1", "2026-01-15", [
      event("1", "2026-01-15", "100.00"),
      event("2", "2026-01-15", "25.00", shipping),
      event("3", "2026-02-01", "10.00"),
      event("4", "2026-02-01", "22.00", { ...shipping, tax_amount: "2.00" }),
      event("5", "2026-02-02", "30.00"),
      event("6", "2026-02-02", "-5.50", {
        ...shipping,
        tax_amount: "-0.50",
        action_type: "RETURN",
        agreement_reason: "REFUND",
        happened_at: "2026-02-03T04:00:00Z", // Still February 2 in Central Time.
      }),
    ]),
    order("2", "2026-02-02", [
      event("7", "2026-02-02", "40.00"),
      event("8", "2026-02-02", "7.70", { ...shipping, tax_amount: "0.70" }),
    ]),
  ]);
  const scope = filters("2026-02-02", "2026-02-02");
  const classifications = new Map([
    ["1", { channel: "wholesale" as const }],
    ["2", { channel: "ecomm" as const }],
  ]);
  const report = summarizeChannels(data, scope, classifications);
  assert.equal(report.current.netSales, 70);
  assert.equal(report.current.shipping, 2);
  assert.equal(report.current.tax, 0.2);
  assert.equal(report.current.totalSales, 72.2);
  assert.equal(report.series[0].shipping, 2);
  assert.equal(report.series[0].comparisonShipping, 20);
  assert.equal(
    report.sources.find((row) => row.source === "shop")!.shipping,
    2,
  );
  assert.equal(
    report.sources.find((row) => row.source === "shop")!.series[0]
      .comparisonShipping,
    20,
  );
  const wholesale = report.channels!.find(
    (row) => row.channel === "wholesale",
  )!;
  assert.equal(wholesale.netSales, 30);
  assert.equal(wholesale.shipping, -5);
  assert.equal(wholesale.comparisonShipping, 20);
  assert.equal(wholesale.series[0].shipping, -5);
  assert.equal(wholesale.series[0].comparisonShipping, 20);
  assert.equal(
    report.channels!.reduce((sum, row) => sum + row.shipping!, 0),
    report.current.shipping,
  );
  const selected = summarizeChannels(
    data,
    { ...scope, businessChannel: "wholesale" },
    classifications,
  );
  assert.equal(selected.current.shipping, -5);
  assert.equal(selected.current.orders, 0);
  assert.deepEqual(selected.channels, report.channels);
  // Missing capture must not turn into zero freight in any presentation.
  const incomplete = summarize(
    { ...data, orders: [{ ...data.orders[0], financial_history: null }] },
    scope,
  );
  assert.equal(incomplete.current.shipping, null);
  assert.equal(incomplete.series[0].shipping, null);
  assert.equal(
    incomplete.sources.find((row) => row.source === "shop")!.shipping,
    null,
  );
});

test("dated financial events replace snapshots, include older order reversals and cancelled placed orders", () => {
  const rows = [
    order("1", "2025-12-01", [
      event("1", "2025-12-01", "100.00"),
      event("2", "2026-04-01", "-20.00", {
        action_type: "RETURN",
        agreement_reason: "REFUND",
        quantity: -1,
      }),
    ]),
    order(
      "2",
      "2026-02-01",
      [
        event("3", "2026-02-01", "108.00", {
          tax_amount: "8.00",
          discount_before_tax: "10.00",
          quantity: 2,
        }),
        event("4", "2026-02-01", "5.50", {
          line_type: "SHIPPING",
          line_item_id: null,
          tax_amount: "0.50",
          quantity: null,
        }),
        event("5", "2026-03-01", "-108.00", {
          tax_amount: "-8.00",
          discount_before_tax: "-10.00",
          action_type: "RETURN",
          agreement_reason: "REFUND",
          quantity: -2,
        }),
      ],
      { cancelled_at: "2026-03-01T00:00:00Z", taxes_included: true },
    ),
    order("3", "2026-01-01", [event("6", "2026-01-01", "999.00")], {
      is_test: true,
    }),
  ];
  const data = snapshot(rows),
    result = summarize(data, filters());
  assert.equal(result.financialBasis, "sales_events");
  assert.equal(result.current.orders, 1);
  assert.equal(result.current.activityOrders, 2);
  assert.equal(result.current.grossSales, 110);
  assert.equal(result.current.discounts, 10);
  assert.equal(result.current.refunds, 120);
  assert.equal(result.current.netSales, -20);
  assert.equal(result.current.shipping, 5);
  assert.equal(result.current.tax, 0.5);
  assert.equal(result.current.totalSales, -14.5);
  assert.equal(result.current.aov, 100);
  assert.equal(result.current.quantity, -1);
  assert.equal(result.items[0].netSales, -20);
  assert.equal(result.items[0].quantity, -1);
  assert.equal(
    result.series.reduce((sum, row) => sum + row.netSales!, 0),
    -20,
  );
  assert.equal(
    result.sources.reduce((sum, row) => sum + row.netSales!, 0),
    -20,
  );
  const drawer = summarizeOrders(data, filters(), 1, 50);
  assert.equal(drawer.placedOrders, 1);
  assert.equal(drawer.total, 2);
  assert.equal(
    drawer.orders.find((row) => row.id === "1")!.placedInPeriod,
    false,
  );
  assert.equal(
    drawer.orders.reduce((sum, row) => sum + row.netSales!, 0),
    -20,
  );
});

test("UPDATE price replacement changes gross and discounts; RETURN and signed adjustments change reversals", () => {
  const rows = [
    order("1", "2026-05-01", [
      event("1", "2026-05-01", "80.00", {
        discount_before_tax: "20.00",
        quantity: 2,
      }),
      event("2", "2026-05-02", "-80.00", {
        action_type: "UPDATE",
        agreement_reason: "ORDER_EDIT",
        discount_before_tax: "-20.00",
        quantity: -2,
      }),
      event("3", "2026-05-02", "70.00", {
        agreement_reason: "ORDER_EDIT",
        discount_before_tax: "30.00",
        quantity: 2,
      }),
      event("4", "2026-05-03", "-70.00", {
        action_type: "RETURN",
        agreement_reason: "REFUND",
        discount_before_tax: "-30.00",
        quantity: -2,
      }),
      event("5", "2026-05-03", "5.00", {
        action_type: "RETURN",
        agreement_reason: "REFUND",
        line_type: "ADJUSTMENT",
        quantity: null,
        line_item_id: null,
      }),
    ]),
  ];
  const result = summarize(snapshot(rows), filters("2026-05-01", "2026-05-03"));
  assert.equal(result.current.grossSales, 100);
  assert.equal(result.current.discounts, 30);
  assert.equal(result.current.refunds, 65);
  assert.equal(result.current.netSales, 5);
  assert.equal(result.current.aov, 80);
  assert.equal(result.current.quantity, 0);
  assert.deepEqual(
    result.items.map((row) => [row.title, row.netSales]),
    [
      ["Order adjustments", 5],
      ["Coffee", 0],
    ],
  );
  assert.equal(
    result.items.reduce((sum, row) => sum + row.netSales!, 0),
    result.current.netSales,
  );
});

test("event dates use Central Time, including midnight and daylight-saving changes", () => {
  const row = order("1", "2025-12-31", [
    event("1", "2026-01-01", "12.00", { happened_at: "2026-01-01T01:30:00Z" }),
    event("2", "2026-03-08", "8.00", {
      happened_at: "2026-03-09T04:30:00Z",
      agreement_reason: "ORDER_EDIT",
    }),
  ]);
  assert.equal(
    summarize(snapshot([row]), filters("2026-01-01", "2026-01-01")).current
      .netSales,
    0,
  );
  assert.equal(
    summarize(snapshot([row]), filters("2026-03-08", "2026-03-08")).current
      .netSales,
    8,
  );
  assert.equal(
    summarize(snapshot([row]), filters("2026-03-09", "2026-03-09")).current
      .netSales,
    0,
  );
});

test("missing, stale, incomplete, duplicate and unsupported histories never become zero money", () => {
  const base = order("1", "2026-01-01", [event("1", "2026-01-01", "10.00")]);
  const history = base.financial_history as Record<string, unknown>;
  const variations = [
    { financial_history: null },
    { financial_history_version: null },
    { updated_at: "2026-10-03T00:00:00Z" },
    { financial_history: { ...history, complete: false } },
    { financial_history: { ...history, event_count: 2 } },
    {
      financial_history: {
        ...history,
        events: [
          event("1", "2026-01-01", "10.00"),
          event("1", "2026-01-01", "10.00"),
        ],
        event_count: 2,
      },
    },
    {
      financial_history: {
        ...history,
        events: [event("1", "2026-01-01", "10.00", { line_type: "UNKNOWN" })],
      },
    },
    {
      financial_history: {
        ...history,
        events: [event("1", "2026-01-01", "NaN")],
      },
    },
  ];
  for (const changes of variations) {
    const row = { ...base, ...changes },
      result = summarize(snapshot([row]), filters());
    assert.equal(result.current.orders, 1);
    assert.equal(result.current.netSales, null);
    assert.equal(result.current.quantity, null);
    assert.equal(result.coverage.financialComplete, false);
    assert.equal(result.coverage.missingFinancialOrders, 1);
    assert.equal(
      summarizeOrders(snapshot([row]), filters(), 1, 50).orders[0].netSales,
      null,
    );
  }
  const empty = summarize(snapshot([order("2", "2026-01-01", [])]), filters());
  assert.equal(empty.current.netSales, 0);
  assert.equal(empty.current.quantity, 0);
  assert.equal(empty.coverage.financialComplete, true);
});

test("stale older-parent candidates block an uncollected possible reversal, even without old event extents", () => {
  const old = order("1", "2023-01-01", [], {
    financial_history: null,
    financial_history_version: null,
  });
  const result = summarize(snapshot([old]), filters());
  assert.equal(result.current.orders, 0);
  assert.equal(result.current.netSales, null);
  assert.equal(result.current.activityOrders, 1);
});

test("gift-card purchases are excluded, other charges reconcile total sales, and tax-inclusive events stay usable", () => {
  const row = order(
    "1",
    "2026-01-01",
    [
      event("1", "2026-01-01", "11.00", { tax_amount: "1.00" }),
      event("2", "2026-01-01", "50.00", {
        line_type: "GIFT_CARD",
        line_item_id: null,
      }),
      event("3", "2026-01-01", "2.00", {
        line_type: "DUTY",
        quantity: null,
        line_item_id: null,
      }),
      event("4", "2026-01-01", "3.00", {
        line_type: "FEE",
        quantity: null,
        line_item_id: null,
      }),
    ],
    { taxes_included: true },
  );
  const result = summarize(snapshot([row]), filters());
  assert.equal(result.current.netSales, 10);
  assert.equal(result.current.tax, 1);
  assert.equal(result.current.duties, 2);
  assert.equal(result.current.fees, 3);
  assert.equal(result.current.totalSales, 16);
  assert.equal(
    result.items.reduce((sum, item) => sum + item.netSales!, 0),
    10,
  );
});

test("source and current payment filters include completed drafts and cancellations consistently", () => {
  const rows = [
    order("1", "2026-01-01", [event("1", "2026-01-01", "10.00")], {
      source_name: "shopify_draft_order",
      sales_channel: null,
      payment_status: "PENDING",
      cancelled_at: stamp,
    }),
    order("2", "2026-01-01", [event("2", "2026-01-01", "20.00")], {
      source_name: "294517",
      payment_status: "PENDING",
    }),
  ];
  const data = snapshot(rows),
    pending = { ...filters(), payments: ["pending" as const] };
  assert.equal(summarize(data, pending).current.orders, 2);
  const all = summarize(data, pending);
  const drafts = summarize(data, { ...pending, source: "draft_orders" });
  assert.equal(drafts.current.orders, 1);
  assert.equal(drafts.current.netSales, 10);
  assert.equal(drafts.items[0].netSales, 10);
  const classifications = new Map([
    ["1", { channel: "wholesale" as const }],
    ["2", { channel: "ecomm" as const }],
  ]);
  const channelDrafts = summarizeChannels(
    data,
    { ...pending, source: "draft_orders" },
    classifications,
  );
  assert.equal(
    channelDrafts.items[0].channels!.find((row) => row.channel === "wholesale")!
      .netSales,
    10,
  );
  assert.equal(
    channelDrafts.items[0].channels!.find((row) => row.channel === "ecomm")!
      .netSales,
    0,
  );
  assert.equal(
    channelDrafts.items[0].channels!.find((row) => row.channel === "ecomm")!
      .quantity,
    0,
  );
  assert.equal(drafts.series[0].netSales, 10);
  const draftSource = all.sources.find((row) => row.source === "draft_orders")!;
  assert.equal(draftSource.label, "Draft-created orders");
  assert.equal(draftSource.orders, 1);
  assert.equal(draftSource.netSales, 10);
  assert.equal(draftSource.share, 1 / 3);
  assert.equal(
    all.sources.reduce((sum, row) => sum + row.netSales!, 0),
    all.current.netSales,
  );
  const draftDrawer = summarizeOrders(
    data,
    { ...pending, source: "draft_orders" },
    1,
    50,
  );
  assert.equal(draftDrawer.total, 1);
  assert.equal(draftDrawer.orders[0].id, "1");
  assert.equal(draftDrawer.orders[0].source, "draft_orders");
  assert.equal(draftDrawer.orders[0].netSales, drafts.current.netSales);
  assert.equal(
    summarize(data, { ...pending, source: "subscriptions" }).current.netSales,
    20,
  );
  assert.equal(
    summarize(data, { ...pending, source: "shop" }).current.netSales,
    0,
  );
  assert.equal(summarizeOrders(data, pending, 1, 50).total, 2);
});

test("money rounds once per source component to integer cents and stays consistent across items and series", () => {
  const row = order("1", "2026-01-01", [
    event("1", "2026-01-01", "9.9950"),
    event("2", "2026-01-02", "-0.9950", {
      action_type: "RETURN",
      agreement_reason: "REFUND",
      quantity: 0,
    }),
  ]);
  const result = summarize(
    snapshot([row]),
    filters("2026-01-01", "2026-01-02"),
  );
  assert.equal(result.current.grossSales, 10);
  assert.equal(result.current.refunds, 1);
  assert.equal(result.current.netSales, 9);
  assert.equal(
    result.series.reduce((sum, row) => sum + row.netSales!, 0),
    9,
  );
  assert.equal(result.items[0].netSales, 9);
  assert.equal(financialHistory(row).complete, true);
});

test("missing comparison history and unclassified source metadata cannot manufacture growth", () => {
  const now = order("1", "2026-09-01", [event("1", "2026-09-01", "10.00")]);
  const previous = order(
    "2",
    "2025-09-01",
    [event("2", "2025-09-01", "20.00")],
    {
      financial_history: null,
      updated_at: "2025-09-01T18:00:00Z",
    },
  );
  const f = parseFilters({
    start: "2026-09-01",
    end: "2026-09-01",
    comparison: "yoy",
  });
  const missing = summarize(snapshot([now, previous]), f);
  assert.equal(missing.current.netSales, 10);
  assert.equal(missing.comparison, null);
  assert.equal(missing.coverage.comparisonFinancialComplete, false);
  assert.ok(missing.sources.every((row) => row.comparisonNetSales === null));
  assert.ok(
    missing.sources.every(
      (row) =>
        row.comparisonInvoiceAdjustmentAdded === null &&
        row.comparisonInvoiceAdjustmentReversed === null,
    ),
  );
  const staleSource = order(
    "2",
    "2025-09-01",
    [event("2", "2025-09-01", "20.00")],
    { source_snapshot_id: "old" },
  );
  const all = summarize(snapshot([now, staleSource]), f);
  assert.equal(all.comparison?.netSales, 20);
  assert.ok(all.sources.every((row) => row.comparisonNetSales === null));
  const shop = summarize(snapshot([now, staleSource]), {
    ...f,
    source: "shop",
  });
  assert.equal(shop.comparison, null);
});

test("one incomplete ledger suppresses every aggregate source and chart monetary value", () => {
  const rows = [
    order("1", "2026-09-01", [event("1", "2026-09-01", "10.00")]),
    order("2", "2026-09-02", [], {
      source_name: "294517",
      financial_history: null,
    }),
  ];
  const result = summarize(snapshot(rows), filters("2026-09-01", "2026-09-03"));
  assert.equal(result.current.netSales, null);
  assert.ok(
    result.sources.every(
      (row) =>
        row.netSales === null && row.grossSales === null && row.share === null,
    ),
  );
  assert.ok(
    result.series.every(
      (row) => row.netSales === null && row.quantity === null,
    ),
  );
  assert.ok(
    result.items.every((row) => row.netSales === null && row.quantity === null),
  );
});

test("unknown product quantities stay unknown without discarding known monetary events", () => {
  const result = summarize(
    snapshot([
      order("1", "2026-01-01", [
        event("1", "2026-01-01", "10.00", { quantity: null }),
      ]),
    ]),
    filters(),
  );
  assert.equal(result.current.netSales, 10);
  assert.equal(result.current.quantity, null);
  assert.equal(result.items[0].quantity, null);
  assert.equal(result.items[0].netSales, 10);
});

test("leap-year comparison dates survive daily, weekly and monthly financial chart buckets", () => {
  for (const [start, end] of [
    ["2025-02-28", "2025-03-01"],
    ["2025-01-01", "2025-12-31"],
    ["2025-01-01", "2026-03-01"],
  ]) {
    for (const comparison of ["yoy", "prior"]) {
      const previousEnd = lastYear(end);
      const data = snapshot([
        order("1", previousEnd, [event("1", previousEnd, "100.00")]),
        order("2", end, [event("2", end, "20.00")]),
      ]);
      const result = summarize(data, parseFilters({ start, end, comparison }));
      const sum = (values: (number | null)[]) =>
        values.reduce<number>((n, v) => n + (v ?? 0), 0);
      assert.equal(
        sum(result.series.map((p) => p.netSales)),
        result.current.netSales,
      );
      if (result.comparison) {
        assert.equal(
          sum(result.series.map((p) => p.comparisonNetSales)),
          result.comparison.netSales,
        );
      } else {
        assert.ok(result.series.every((p) => p.comparisonNetSales === null));
      }
      for (const product of result.items) {
        assert.equal(
          sum(product.series.map((p) => p.comparisonNetSales)),
          product.comparisonNetSales,
        );
        assert.equal(
          sum(product.series.map((p) => p.comparisonQuantity)),
          product.comparisonQuantity,
        );
      }
      for (const group of result.sources) {
        if (group.comparisonNetSales !== null) {
          assert.equal(
            sum(group.series.map((p) => p.comparisonNetSales)),
            group.comparisonNetSales,
          );
        } else {
          assert.ok(group.series.every((p) => p.comparisonNetSales === null));
        }
      }
      if (comparison === "yoy") {
        assert.equal(result.comparison!.netSales, 100);
        assert.equal(result.series.at(-1)!.comparisonNetSales, 100);
      }
      assert.equal(result.items[0].series.at(-1)!.comparisonNetSales, 100);
    }
  }
});

test("confirmed missing merchandise contributes once on its sale date and stale evidence reopens the flag", () => {
  const row = order("44379", "2026-09-10", [
    event("201", "2026-09-10", "0.00"),
    event("202", "2026-09-10", "29.05", {
      line_type: "SHIPPING",
      line_item_id: null,
      quantity: null,
    }),
  ]);
  const s = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[row.id, { channel: "fh_roasted" }]]),
  };
  const f = filters("2026-09-07", "2026-10-04");
  assert.equal(summarize(s, f).current.missingInvoiceOrders, 1);
  assert.equal(summarize(s, f).current.aov, null);
  row.invoice_reporting = {
    merchandiseResolution: {
      version: 1,
      orderId: row.id,
      currency: "USD",
      amount: "192.20",
      financialHash: invoiceFinancialHash(row),
      actor: "72",
      source: "Confirmed order note",
      savedAt: stamp,
    },
  };
  const resolved = summarize(s, f);
  assert.equal(resolved.current.missingInvoiceOrders, 0);
  assert.equal(resolved.current.netSales, 0);
  assert.equal(resolved.current.shipping, 29.05);
  assert.equal(resolved.current.invoiceAdjustment, 192.2);
  assert.equal(resolved.current.invoiceAdjustmentAdded, 192.2);
  assert.equal(resolved.current.invoiceAdjustmentReversed, 0);
  assert.equal(resolved.current.aov, 192.2);
  assert.equal(
    resolved.series.reduce((n, p) => n + (p.invoiceAdjustment ?? 0), 0),
    192.2,
  );
  assert.equal(summarizeOrders(s, f, 1, 50).orders[0].invoiceAdjustment, 192.2);
  assert.equal(
    summarize(s, filters("2026-09-11", "2026-10-04")).current.invoiceAdjustment,
    0,
  );
  assert.equal(
    summarize(s, filters("2026-09-11", "2026-10-04")).current
      .invoiceAdjustmentAdded,
    0,
  );
  assert.equal(
    summarize(
      { ...s, invoiceChannels: new Map([[row.id, { channel: "wholesale" }]]) },
      f,
    ).current.invoiceAdjustment,
    0,
  );
  const resolution = (
    row.invoice_reporting as { merchandiseResolution: { amount: string } }
  ).merchandiseResolution;
  resolution.amount = "0.00";
  assert.equal(
    summarize(s, f).current.missingInvoiceOrders,
    0,
    "confirmed zero clears the flag without inventing sales",
  );
  assert.equal(summarize(s, f).current.invoiceAdjustment, 0);
  assert.equal(summarize(s, f).current.aov, 0);
  resolution.amount = "192.20";
  const h = row.financial_history as { events: { total_amount: string }[] };
  h.events[1].total_amount = "30.00";
  assert.equal(summarize(s, f).current.missingInvoiceOrders, 1);
  assert.equal(summarize(s, f).current.aov, null);
  assert.equal(
    summarize(s, f).current.invoiceAdjustment,
    0,
    "changed evidence never silently reuses an old decision",
  );
});

test("AOV uses the same placed-order cohort for current, comparison, channels and sources, excluding later activity and freight", () => {
  const current = order("1", "2026-08-03", [
    event("101", "2026-08-03", "0.00", { discount_before_tax: "200.00" }),
    event("102", "2026-08-03", "11.00", {
      line_type: "SHIPPING",
      tax_amount: "1.00",
    }),
    event("103", "2026-08-04", "0.00", {
      agreement_reason: "REFUND",
      action_type: "RETURN",
      discount_before_tax: "-50.00",
    }),
  ]);
  const older = order(
    "2",
    "2026-06-01",
    [
      event("201", "2026-06-01", "0.00", { discount_before_tax: "600.00" }),
      event("202", "2026-08-05", "0.00", {
        agreement_reason: "REFUND",
        action_type: "RETURN",
        discount_before_tax: "-600.00",
      }),
    ],
    { source_name: "shopify_draft_order", sales_channel: null },
  );
  const prior = order("3", "2026-07-03", [
    event("301", "2026-07-03", "0.00", { discount_before_tax: "100.00" }),
    event("302", "2026-07-05", "0.00", {
      agreement_reason: "REFUND",
      action_type: "RETURN",
      discount_before_tax: "-20.00",
    }),
  ]);
  const priced = order(
    "4",
    "2026-08-07",
    [
      event("401", "2026-08-07", "100.00", {
        tax_amount: "10.00",
        discount_before_tax: "10.00",
      }),
      event("402", "2026-08-07", "22.00", {
        line_type: "SHIPPING",
        tax_amount: "2.00",
      }),
      event("403", "2026-09-02", "-90.00", {
        agreement_reason: "ORDER_EDIT",
        action_type: "UPDATE",
      }),
      event("404", "2026-09-02", "60.00", {
        agreement_reason: "ORDER_EDIT",
        action_type: "UPDATE",
      }),
    ],
    { source_name: "subscription_contract" },
  );
  const classifications = new Map([
    [current.id, { channel: "fh_roasted" as const }],
    [older.id, { channel: "fh_roasted" as const }],
    [prior.id, { channel: "fh_roasted" as const }],
    [priced.id, { channel: "ecomm" as const }],
  ]);
  const data = {
    ...snapshot([current, older, prior, priced]),
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
  };
  const original = structuredClone(data);
  const result = summarizeChannels(
    data,
    filters("2026-08-01", "2026-08-31"),
    classifications,
  );
  assert.equal(result.current.orders, 2);
  assert.equal(result.current.aov, 145); // (200 restored + 90 after discounts) / 2.
  assert.equal(result.current.netSales, 90);
  assert.equal(result.current.invoiceAdjustment, -450); // 200 - 50 - older 600.
  assert.equal(result.current.shipping, 30);
  assert.equal(result.comparison!.orders, 1);
  assert.equal(result.comparison!.aov, 100);
  assert.equal(result.comparison!.invoiceAdjustment, 80);
  assert.equal(
    result.channels!.find((row) => row.channel === "fh_roasted")!.aov,
    200,
  );
  assert.equal(result.sources.find((row) => row.source === "shop")!.aov, 200);
  assert.equal(
    result.sources.find((row) => row.source === "subscriptions")!.aov,
    90,
  );
  const oldSource = result.sources.find(
    (row) => row.source === "draft_orders",
  )!;
  assert.equal(oldSource.orders, 0);
  assert.equal(oldSource.aov, null);
  for (const groups of [result.channels!, result.sources]) {
    assert.equal(
      groups.reduce(
        (sum, row) => sum + (row.orders ? row.aov! * row.orders : 0),
        0,
      ),
      result.current.aov! * result.current.orders,
    );
  }
  const returnOnly = summarize(data, filters("2026-08-05", "2026-08-05"));
  assert.equal(returnOnly.current.orders, 0);
  assert.equal(returnOnly.current.aov, null);
  assert.equal(returnOnly.current.invoiceAdjustment, -600);
  const editedPeriod = summarize(data, filters("2026-08-01", "2026-09-30"));
  assert.equal(editedPeriod.current.aov, 145);
  assert.equal(editedPeriod.current.netSales, 60);
  assert.deepEqual(data, original);
});

test("AOV applies saved discount and verified missing-price decisions once on the initial order basis", () => {
  const discounted = (id: string, net = "0.00", discount = "100.00") =>
    order(id, "2026-08-03", [
      event(`${id}01`, "2026-08-03", net, { discount_before_tax: discount }),
    ]);
  const decide = (row: OrderRow, mode: string, amount?: string) => ({
    ...row,
    invoice_reporting: {
      pricingDecision: {
        version: 1,
        orderId: row.id,
        currency: "USD",
        mode,
        amount,
        financialHash: invoiceFinancialHash(row),
        source: "Verified invoice",
        actor: "72",
        savedAt: stamp,
      },
    },
  });
  const keptFh = decide(discounted("1"), "keep_discount");
  const restoredWholesale = decide(
    order("2", "2026-08-03", [
      event("201", "2026-08-03", "80.00", { discount_before_tax: "20.00" }),
      event("202", "2026-08-09", "-80.00", {
        agreement_reason: "REFUND",
        action_type: "RETURN",
        discount_before_tax: "-20.00",
      }),
    ]),
    "restore_discount",
  );
  const restoredPartialFh = decide(
    discounted("3", "80.00", "20.00"),
    "restore_discount",
  );
  const missing = order("4", "2026-08-03", [
    event("401", "2026-08-03", "0.00"),
    event("402", "2026-08-03", "0.00", { line_item_id: "11" }),
    event("403", "2026-08-03", "20.00", { line_type: "SHIPPING" }),
  ]);
  const manual = decide(missing, "manual_amount", "120.00");
  const confirmedZero = {
    ...missing,
    invoice_reporting: {
      merchandiseResolution: {
        version: 1,
        orderId: missing.id,
        currency: "USD",
        amount: "0.00",
        financialHash: invoiceFinancialHash(missing),
        source: "Verified free order",
        actor: "72",
        savedAt: stamp,
      },
    },
  };
  for (const [row, channel, expected] of [
    [keptFh, "fh_roasted", 0],
    [restoredWholesale, "wholesale", 100],
    [restoredPartialFh, "fh_roasted", 100],
    [manual, "fh_roasted", 120],
    [confirmedZero, "fh_roasted", 0],
  ] as const) {
    const data = {
      ...snapshot([row]),
      invoiceReportingAvailable: true,
      invoiceChannels: new Map([[row.id, { channel }]]),
    };
    const result = summarizeChannels(
      data,
      filters("2026-08-01", "2026-08-31"),
      data.invoiceChannels,
    );
    assert.equal(
      result.current.aov,
      expected,
      `${channel} ${JSON.stringify(row.invoice_reporting)}`,
    );
    assert.equal(
      result.channels!.find((group) => group.channel === channel)!.aov,
      expected,
    );
    assert.equal(
      result.sources.find((group) => group.source === "shop")!.aov,
      expected,
    );
    assert.equal(result.current.orders, 1);
  }
});

test("AOV stays unknown for missing initial prices or evidence rather than treating them as zero", () => {
  const missingPrice = order("1", "2026-08-03", [
    event("101", "2026-08-03", "0.00"),
    event("102", "2026-08-03", "20.00", { line_type: "SHIPPING" }),
  ]);
  const noInitial = order("2", "2026-08-03", [
    event("201", "2026-08-04", "50.00", { agreement_reason: "ORDER_EDIT" }),
  ]);
  const empty = order("3", "2026-08-03", []);
  const incomplete = { ...missingPrice, financial_captured_at: null };
  const noCurrency = { ...missingPrice, currency: null };
  for (const row of [missingPrice, noInitial, empty, incomplete, noCurrency]) {
    const data = {
      ...snapshot([row]),
      invoiceReportingAvailable: true,
      invoiceChannels: new Map([[row.id, { channel: "fh_roasted" as const }]]),
    };
    const result = summarizeChannels(
      data,
      filters("2026-08-01", "2026-08-31"),
      data.invoiceChannels,
    );
    assert.equal(result.current.orders, 1);
    assert.equal(result.current.aov, null);
    assert.equal(
      result.channels!.find((group) => group.channel === "fh_roasted")!.aov,
      null,
    );
    assert.equal(
      result.sources.find((group) => group.source === "shop")!.aov,
      null,
    );
  }
  const free = order("4", "2026-08-03", [event("401", "2026-08-03", "0.00")]);
  assert.equal(
    summarize(snapshot([free]), filters("2026-08-01", "2026-08-31")).current
      .aov,
    0,
  );
});

test("missing older-order activity does not erase a verified placed-order AOV", () => {
  const known = order("1", "2026-08-03", [
    event("101", "2026-08-03", "100.00"),
  ]);
  const older = order(
    "2",
    "2026-07-01",
    [event("201", "2026-07-01", "50.00")],
    {
      financial_captured_at: null,
      source_name: "shopify_draft_order",
      sales_channel: null,
    },
  );
  const result = summarize(
    snapshot([known, older]),
    filters("2026-08-01", "2026-08-31"),
  );
  assert.equal(result.current.orders, 1);
  assert.equal(result.current.netSales, null);
  assert.equal(result.current.aov, 100);
  assert.equal(result.sources.find((row) => row.source === "shop")!.aov, 100);
});

test("pricing-adjusted AOV leaves original Shopify merchandise in the customer review preview unchanged", () => {
  const row = order("1", "2026-08-03", [
    event("101", "2026-08-03", "0.00", { discount_before_tax: "100.00" }),
  ]);
  const category = { channel: "fh_roasted" as const };
  const calendar = [
    {
      key: "2026-P8",
      year: 2026,
      number: 8,
      start: "2026-08-01",
      end: "2026-08-31",
    },
  ];
  const data = {
    ...snapshot([row]),
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[row.id, category]]),
  };
  assert.equal(
    summarize(data, filters("2026-08-01", "2026-08-31")).current.aov,
    100,
  );
  const review = buildCustomerOrderReview(
    row,
    [item(row.id)],
    category,
    calendar,
  );
  assert.equal(review.order.originalNet, 0);
  assert.equal(review.order.originalMerchandise, 100);
  assert.equal(review.impacts[0].initialMerchandise, 0);
  assert.equal(review.impacts[0].orders, 1);
});
