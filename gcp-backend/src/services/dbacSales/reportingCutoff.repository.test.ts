import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { parseFilters } from "./filters";
import type { OrderRow } from "./summary";

test("sales and order reports keep the Phoenix yesterday cutoff after Central midnight while leaving explicit snapshots and raw ledgers intact", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-21T05:15:00Z"),
  });
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  const stamp = "2026-10-20T12:00:00Z";
  const event = (id: string, date: string, total: string, refund = false) => ({
    sale_id: `gid://shopify/Sale/${id}`,
    agreement_id: `gid://shopify/SalesAgreement/${id}`,
    happened_at: `${date}T12:00:00Z`,
    agreement_reason: refund ? "REFUND" : "ORDER",
    action_type: refund ? "RETURN" : "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: 1,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: "0.00",
    discount_after_tax: "0.00",
  });
  const row = (
    id: string,
    date: string,
    events: ReturnType<typeof event>[],
  ): OrderRow =>
    ({
      id,
      name: `#${id}`,
      date,
      currency: "USD",
      is_test: false,
      cancelled_at: null,
      payment_status: "paid",
      fulfillment_status: "fulfilled",
      updated_at: stamp,
      financial_order_updated_at: stamp,
      financial_captured_at: stamp,
      financial_history_version: 1,
      financial_history: {
        version: 1,
        order_id: id,
        order_updated_at: stamp,
        captured_at: stamp,
        complete: true,
        event_count: events.length,
        agreement_count: events.length,
        events,
      },
      invoice_reporting: {},
      financial_first_event_date: date,
      financial_last_event_date: "2026-10-20",
    }) as OrderRow;
  const orders = [
    row("1", "2026-10-19", [
      event("1", "2026-10-19", "100.00"),
      event("2", "2026-10-20", "-50.00", true),
    ]),
    row("2", "2026-10-20", [event("3", "2026-10-20", "999.00")]),
  ];
  const classifications = new Map(
    orders.map((order) => [order.id, { channel: "wholesale" as const }]),
  );
  const calendar = [
    {
      key: "2025-P10",
      year: 2025,
      number: 10,
      start: "2025-09-29",
      end: "2025-11-02",
    },
    {
      key: "2026-P10",
      year: 2026,
      number: 10,
      start: "2026-10-05",
      end: "2026-11-08",
    },
  ];
  const columns = [
    "brand_id",
    "shop_domain",
    "order_id",
    "order_name",
    "order_date",
    "currency",
    "is_test",
    "cancelled_at",
    "financial_status",
    "fulfillment_status",
    "updated_at",
    "financial_history_version",
    "financial_order_updated_at",
    "financial_captured_at",
    "financial_history",
    "financial_first_event_date",
    "financial_last_event_date",
    "invoice_reporting",
  ];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("information_schema.columns"))
        return {
          rows: [
            ...columns.map((column_name) => ({
              table_name: "shopify_orders",
              column_name,
            })),
            ...[
              "brand_id",
              "shop_domain",
              "order_id",
              "line_item_id",
              "quantity",
            ].map((column_name) => ({
              table_name: "shopify_order_items",
              column_name,
            })),
          ],
        };
      if (sql.includes("min(order_date)"))
        return {
          rows: [
            {
              first_date: "2024-01-01",
              last_date: "2026-10-20",
              updated: stamp,
              has_sources: false,
            },
          ],
        };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: orders };
      return { rows: [] };
    },
    release() {},
  };
  for (const [name, value] of [
    ["../../config/db", { pool: { connect: async () => client } }],
    [
      "../../repositories/shopifyChannels.repo",
      { classifyOrders: async () => classifications },
    ],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      { readDbacFiscalPeriods: async () => calendar },
    ],
  ] as [string, unknown][]) {
    const id = req.resolve(name),
      old = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (old) req.cache[id] = old;
      else delete req.cache[id];
    });
  }
  const repoId = req.resolve("../../repositories/dbacSales.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacSales.repo");
  const filters = parseFilters({
    start: "2026-10-05",
    end: "2026-11-08",
    fiscalPeriod: "2026-P10",
    dateBasis: "sales",
    workbookHistory: "true",
  });
  const report = await repo.getDbacSales(filters);
  assert.equal(report.filters.end, "2026-10-19");
  assert.equal(report.current.netSales, 100);
  assert.equal(report.current.orders, 1);
  assert.deepEqual(report.comparisonPeriod, {
    start: "2025-09-29",
    end: "2025-10-13",
  });
  const read = calls.find(({ sql }) => sql.includes("LIMIT 100001"))!;
  assert.deepEqual(read.values?.slice(2, 6), [
    "2026-10-05",
    "2026-10-19",
    "2025-09-29",
    "2025-10-13",
  ]);
  const listed = await repo.getDbacOrders(filters, 1, 20);
  assert.equal(listed.orders.length, 1);
  assert.equal(listed.orders[0].id, "1");
  assert.equal(listed.orders[0].netSales, 100);
  const explicit = await repo.readSnapshot(filters, true, true);
  assert.equal(explicit.orders.length, 2);
  assert.equal(
    (explicit.orders[0].financial_history as { events: unknown[] }).events
      .length,
    2,
  );
  assert.equal(filters.end, "2026-11-08");
  assert(!calls.some(({ sql }) => /^(?:UPDATE|INSERT|DELETE)\b/.test(sql)));
});

test("calendar metadata reports Phoenix today and yesterday across the Phoenix midnight boundary", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-21T05:15:00Z"),
  });
  const req = createRequire(__filename);
  const dbId = req.resolve("../../config/db"),
    oldDb = req.cache[dbId];
  req.cache[dbId] = Object.assign(new Module(dbId), {
    loaded: true,
    exports: {
      pool: {
        query: async () => ({
          rows: [
            { year: 2026, number: 10, start: "2026-10-05", end: "2026-11-08" },
          ],
        }),
      },
    },
  });
  const repoId = req.resolve("../../repositories/dbacFiscalPeriods.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldDb) req.cache[dbId] = oldDb;
    else delete req.cache[dbId];
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const { getDbacFiscalPeriods } = req(
    repoId,
  ) as typeof import("../../repositories/dbacFiscalPeriods.repo");
  const calendar = await getDbacFiscalPeriods();
  assert.equal(calendar.today, "2026-10-20");
  assert.equal(calendar.reportingThrough, "2026-10-19");
  assert.equal(calendar.reportingTimezone, "America/Phoenix");
  assert.equal(calendar.periods[0].end, "2026-11-08");
  t.mock.timers.setTime(new Date("2026-10-21T07:00:00Z").valueOf());
  const afterMidnight = await getDbacFiscalPeriods();
  assert.equal(afterMidnight.today, "2026-10-21");
  assert.equal(afterMidnight.reportingThrough, "2026-10-20");
  assert.equal(afterMidnight.reportingTimezone, "America/Phoenix");
});
