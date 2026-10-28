import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { parseFilters } from "./filters";

test("repository bounds parameterized serving reads in a read-only transaction and reports unavailable metadata", async (t) => {
  const req = createRequire(__filename);
  const id = req.resolve("../../config/db");
  const old = req.cache[id];
  const calls: { sql: string; values?: unknown[] }[] = [];
  let mode: "available" | "missing" | "unfilled" | "financial" = "available";
  let released = 0;
  let missingCategories = false;
  let omitItems = false;
  let fiscalRows = [
    { year: 2025, number: 8, start: "2025-08-04", end: "2025-08-31" },
    { year: 2026, number: 8, start: "2026-08-10", end: "2026-09-06" },
  ];
  const orderCols = [
    "brand_id",
    "shop_domain",
    "order_id",
    "order_name",
    "order_date",
    "financial_status",
    "fulfillment_status",
    "is_test",
    "cancelled_at",
    "taxes_included",
    "currency",
    "current_subtotal",
    "original_subtotal",
    "original_discount",
    "current_total",
    "current_tax",
    "current_discount",
    "shipping_amount",
    "refunded_amount",
    "synced_at",
    "source_name",
    "sales_channel",
    "order_tags",
    "order_snapshot_id",
    "source_metadata_snapshot_id",
  ];
  const itemCols = [
    "brand_id",
    "shop_domain",
    "order_id",
    "line_item_id",
    "quantity",
    "current_quantity",
    "variant_id",
    "sku",
    "title",
    "original_unit_price",
    "discounted_unit_price",
  ];
  const fakeClient = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("FROM public.fiscal_periods"))
        return { rows: fiscalRows };
      if (missingCategories && sql.includes("app_shopify_channels"))
        throw Object.assign(new Error("not installed"), { code: "42P01" });
      if (sql.includes("information_schema.columns"))
        return {
          rows:
            mode === "missing"
              ? []
              : [
                  ...[
                    ...orderCols,
                    ...(mode === "financial"
                      ? [
                          "updated_at",
                          "financial_history_version",
                          "financial_order_updated_at",
                          "financial_captured_at",
                          "financial_history",
                          "financial_first_event_date",
                          "financial_last_event_date",
                          "invoice_reporting",
                        ]
                      : []),
                  ].map((column_name) => ({
                    table_name: "shopify_orders",
                    column_name,
                  })),
                  ...(omitItems ? [] : itemCols).map((column_name) => ({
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
              last_date: "2026-10-01",
              updated: "2026-10-01 00:00:00+00",
              has_sources: mode === "available" || mode === "financial",
            },
          ],
        };
      if (sql.includes("FROM serving.shopify_orders"))
        return { rows: [{ id: "o1", name: "#1", date: "2026-09-01" }] };
      return { rows: [] };
    },
    release: () => {
      released++;
    },
  };
  req.cache[id] = Object.assign(new Module(id), {
    exports: { pool: { connect: async () => fakeClient } },
    loaded: true,
  });
  const repoId = req.resolve("../../repositories/dbacSales.repo");
  const oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (old) req.cache[id] = old;
    else delete req.cache[id];
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacSales.repo");
  const filters = parseFilters({ start: "2026-09-01", end: "2026-09-30" });
  const result = await repo.readSnapshot(filters);
  assert.equal(result.sourceFiltering, true);
  assert.equal(result.updatedAt, "2026-10-01T00:00:00.000Z");
  assert.equal(calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.ok(calls.some((call) => call.sql.includes("statement_timeout")));
  const orderRead = calls.find((call) => call.sql.includes("LIMIT 100001"))!;
  assert.deepEqual(orderRead.values, [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "2026-09-01",
    "2026-09-30",
    "2025-09-01",
    "2025-09-30",
    "2025-09-01",
    "2025-09-30",
  ]);
  assert.ok(!orderRead.sql.includes("dunn-brothers-coffee"));
  const itemRead = calls.find((call) => call.sql.includes("LIMIT 300001"))!;
  assert.deepEqual(itemRead.values, [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    ["o1"],
  ]);
  assert.equal(calls.at(-1)?.sql, "COMMIT");
  assert.equal(released, 1);

  calls.length = 0;
  omitItems = true;
  const lightweight = await repo.readSnapshot(filters, true, false, {
    includeItems: false,
  });
  assert.deepEqual(lightweight.items, []);
  assert.deepEqual(
    calls.find((c) => c.sql.includes("information_schema.columns"))!.values,
    [["shopify_orders"]],
  );
  assert.ok(
    !calls.some((c) => c.sql.includes("FROM serving.shopify_order_items")),
  );
  await assert.rejects(
    repo.readSnapshot(filters),
    (e: unknown) => (e as { status: number }).status === 503,
  );
  omitItems = false;

  calls.length = 0;
  mode = "financial";
  const financial = await repo.readSnapshot(filters);
  assert.equal(financial.financialAccounting, true);
  const financialRead = calls.find((call) =>
    call.sql.includes("LIMIT 100001"),
  )!;
  assert.ok(financialRead.sql.includes("financial_first_event_date<=$4::date"));
  assert.ok(financialRead.sql.includes("financial_last_event_date>=$3::date"));
  assert.ok(
    financialRead.sql.includes(
      "financial_order_updated_at IS DISTINCT FROM updated_at",
    ),
  );
  assert.ok(financialRead.sql.includes("AT TIME ZONE 'America/Chicago'"));
  assert.ok(financialRead.sql.includes("financial_history IS NULL"));
  assert.ok(financialRead.sql.includes("financial_captured_at IS NULL"));
  assert.ok(financialRead.sql.includes("updated_at IS NULL"));
  assert.ok(
    financialRead.sql.includes("jsonb_typeof(financial_history->'events')"),
  );
  assert.ok(
    financialRead.sql.includes(
      '"financial_history"::jsonb AS "financial_history"',
    ),
  );
  assert.deepEqual(financialRead.values, orderRead.values);
  calls.length = 0;
  await repo.readSnapshot(filters, true);
  const drawerRead = calls.find((call) => call.sql.includes("LIMIT 100001"))!;
  assert.equal(drawerRead.values!.length, 4);
  assert.ok(drawerRead.sql.includes("financial_first_event_date"));

  calls.length = 0;
  await repo.readSnapshot(filters, true, false, { orderId: "o1" });
  const singleOrderRead = calls.find((call) =>
    call.sql.includes("LIMIT 100001"),
  )!;
  assert.ok(singleOrderRead.sql.includes("AND order_id=$5::text"));
  assert.deepEqual(singleOrderRead.values, [...drawerRead.values!, "o1"]);
  assert.ok(singleOrderRead.sql.includes("financial_first_event_date"));

  calls.length = 0;
  await repo.readSnapshot({ ...filters, dateBasis: "invoice" }, true);
  const invoiceRead = calls.find((call) => call.sql.includes("LIMIT 100001"))!;
  assert.ok(
    invoiceRead.sql.includes(
      "invoice_reporting->'dateEvidence'->>'date' BETWEEN $3::text AND $4::text",
    ),
  );
  assert.deepEqual(invoiceRead.values, drawerRead.values);

  calls.length = 0;
  const fiscal = await repo.readSnapshot(
    parseFilters({
      start: "2026-08-10",
      end: "2026-09-06",
      fiscalPeriod: "2026-P8",
    }),
  );
  assert.equal(fiscal.fiscalPeriods!.length, 2);
  assert.deepEqual(
    calls.find((call) => call.sql.includes("FROM public.fiscal_periods"))!
      .values,
    ["dunn_brothers"],
  );
  assert.deepEqual(
    calls.find((call) => call.sql.includes("LIMIT 100001"))!.values,
    [
      "dunn_brothers",
      "dunn-brothers-coffee.myshopify.com",
      "2026-08-10",
      "2026-09-06",
      "2025-08-04",
      "2025-08-31",
      "2025-08-04",
      "2025-08-31",
    ],
  );

  fiscalRows = [
    { year: 2025, number: 7, start: "2025-06-30", end: "2025-08-03" },
    fiscalRows[0],
    { year: 2025, number: 9, start: "2025-09-01", end: "2025-09-28" },
    { year: 2026, number: 7, start: "2026-07-06", end: "2026-08-09" },
    fiscalRows[1],
    { year: 2026, number: 9, start: "2026-09-07", end: "2026-10-04" },
  ];
  const qtd = parseFilters({
    start: "2026-07-06",
    end: "2026-08-12",
    fiscalPeriod: "2026-P8",
    fiscalHorizon: "quarter",
  });
  calls.length = 0;
  await repo.readSnapshot(qtd);
  assert.deepEqual(
    calls.find((call) => call.sql.includes("LIMIT 100001"))!.values,
    [
      "dunn_brothers",
      "dunn-brothers-coffee.myshopify.com",
      "2026-07-06",
      "2026-08-12",
      "2025-06-30",
      "2025-08-06",
      "2025-06-30",
      "2025-08-06",
    ],
  );
  calls.length = 0;
  await repo.readSnapshot(qtd, true);
  assert.deepEqual(
    calls.find((call) => call.sql.includes("LIMIT 100001"))!.values,
    [
      "dunn_brothers",
      "dunn-brothers-coffee.myshopify.com",
      "2026-07-06",
      "2026-08-12",
    ],
  );

  calls.length = 0;
  mode = "unfilled";
  const unfilled = await repo.readSnapshot(filters);
  assert.equal(unfilled.sourceFiltering, false);
  await assert.rejects(
    repo.readSnapshot({ ...filters, source: "shop" }),
    (error: unknown) => (error as { status?: number }).status === 400,
  );
  assert.equal(calls.at(-1)?.sql, "ROLLBACK");

  missingCategories = true;
  calls.length = 0;
  const withoutCategories = await repo.readSnapshot(filters, false, true);
  assert.equal(withoutCategories.classifications, undefined);
  assert(calls.some((c) => c.sql === "ROLLBACK TO SAVEPOINT category_read"));
  assert.equal(calls.at(-1)?.sql, "COMMIT");
  await assert.rejects(
    repo.readSnapshot(
      { ...filters, businessChannel: "wholesale" },
      false,
      true,
    ),
    (e: unknown) => (e as { status: number }).status === 503,
  );
  missingCategories = false;
  calls.length = 0;
  mode = "missing";
  await assert.rejects(
    repo.readSnapshot(filters),
    (error: unknown) => (error as { status?: number }).status === 503,
  );
  assert.equal(calls.at(-1)?.sql, "ROLLBACK");
  assert.ok(
    !calls.some((call) => call.sql.includes("FROM serving.shopify_orders")),
  );
});
