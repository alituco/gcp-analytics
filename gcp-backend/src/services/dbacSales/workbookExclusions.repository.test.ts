import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import {
  REVIEWED_WORKBOOK_COVERAGE,
  workbookReviewHash,
} from "./workbookExclusions";
import type { OrderRow } from "./summary";
import { BRAND, SHOP_DOMAIN } from "./filters";

test("workbook review spans covered fiscal years and bounds reads and flags to workbook dates", async (t) => {
  const req = createRequire(__filename);
  const coverage = REVIEWED_WORKBOOK_COVERAGE;
  const periods = [
    { year: 2024, number: 11, start: "2024-11-04", end: "2024-12-01" },
    { year: 2024, number: 12, start: "2024-12-02", end: "2024-12-29" },
    { year: 2025, number: 1, start: "2024-12-30", end: "2025-01-26" },
    { year: 2026, number: 9, start: "2026-09-07", end: "2026-10-04" },
    { year: 2026, number: 10, start: "2026-10-05", end: "2026-11-01" },
    { year: 2027, number: 1, start: "2027-01-04", end: "2027-01-31" },
  ].map((p) => ({ ...p, key: `${p.year}-P${p.number}` }));
  const classification = {
    channel: "cpg",
    customerId: "gid://shopify/Customer/456",
    accountName: "Mapped customer",
  };
  const order = (id: string, date: string, invoiceDate = date) => ({
    id,
    name: `#${id}`,
    date,
    invoice_reporting: {
      dateEvidence: {
        version: 1,
        orderId: id,
        date: invoiceDate,
        basis: "invoice",
        source: "workbook:test",
        sourceRow: 2,
      },
      workbookExclusion: {
        version: 1,
        orderId: id,
        customerId: classification.customerId,
        channel: classification.channel,
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: coverage.start,
        cutoff: coverage.end,
        reportingDate: invoiceDate,
        source: `workbook:${"a".repeat(64)}`,
      },
    },
  });
  const orders = [
    order("1", "2024-12-28", "2025-01-01"),
    order("2", coverage.start),
    order("3", "2025-01-01"),
    order("4", coverage.end),
    order("5", "2026-10-03", coverage.end),
    // Group by the captured order date, not its invoice date.
    order("6", "2024-12-30", "2026-09-08"),
  ];
  const orderColumns = [
    "brand_id",
    "shop_domain",
    "order_id",
    "order_name",
    "order_date",
    "is_test",
    "cancelled_at",
    "financial_status",
    "current_subtotal",
    "current_total",
    "current_tax",
    "current_discount",
    "shipping_amount",
    "refunded_amount",
    "synced_at",
    "updated_at",
    "financial_history_version",
    "financial_order_updated_at",
    "financial_captured_at",
    "financial_history",
    "financial_first_event_date",
    "financial_last_event_date",
    "invoice_reporting",
  ];
  const calls: { sql: string; values?: unknown[] }[] = [];
  let schemaColumns = orderColumns;
  let categoryError: string | null = null;
  let released = 0;
  let classifiedIds: string[] = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("information_schema.columns"))
        return {
          rows: [
            ...schemaColumns.map((column_name) => ({
              table_name: "shopify_orders",
              column_name,
            })),
          ],
        };
      if (sql.includes("min(order_date)"))
        return {
          rows: [
            {
              first_date: "2024-01-01",
              last_date: "2026-10-08",
              updated: null,
            },
          ],
        };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: orders };
      return { rows: [] };
    },
    release() {
      released++;
    },
  };
  for (const [name, value] of [
    ["../../config/db", { pool: { connect: async () => client } }],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      { readDbacFiscalPeriods: async () => periods },
    ],
    [
      "../../repositories/shopifyChannels.repo",
      {
        classifyOrders: async (ids: string[]) => {
          classifiedIds = ids;
          if (categoryError)
            throw Object.assign(new Error("not installed"), {
              code: categoryError,
            });
          return new Map(orders.map((o) => [o.id, classification]));
        },
      },
    ],
  ] as const) {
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
  const { getDbacWorkbookExclusions } = req(
    repoId,
  ) as typeof import("../../repositories/dbacSales.repo");

  const result = await getDbacWorkbookExclusions();
  assert.equal(result.year, "all");
  assert.deepEqual(result.coverage, coverage);
  assert.equal(result.total, 4);
  assert.equal(result.pendingCount, 4);
  assert.equal(result.resolvedCount, 0);
  assert.deepEqual(
    result.periods.map((p) => p.key),
    ["2024-P12", "2025-P1", "2026-P9"],
  );
  assert.deepEqual(
    result.periods[1].orders.map((o) => o.id),
    ["6", "3"],
  );
  assert.equal(result.periods[0].start, "2024-12-02");
  assert.equal(result.periods[2].end, "2026-10-04");
  assert.deepEqual(
    calls.find((c) => c.sql.includes("LIMIT 100001"))!.values?.slice(2),
    [coverage.start, coverage.end],
  );
  assert.equal(calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(calls.at(-1)?.sql, "COMMIT");
  const candidateRead = calls.find((c) => c.sql.includes("LIMIT 100001"))!;
  assert.ok(
    candidateRead.sql.includes("invoice_reporting ? 'workbookExclusion'"),
  );
  assert.ok(
    candidateRead.sql.includes("order_date BETWEEN $3::date AND $4::date"),
  );
  assert.ok(
    !calls.some(
      (c) =>
        c.sql.includes("min(order_date)") ||
        c.sql.includes("FROM serving.shopify_order_items"),
    ),
  );
  assert.deepEqual(classifiedIds, ["2", "3", "4", "6"]);
  assert.equal(released, 1);

  // Confirming exclusion clears the pending badge without losing the original
  // flag or the reviewer from the Reviewed view.
  Object.assign(orders[2].invoice_reporting, {
    workbookReview: {
      version: 1,
      orderId: orders[2].id,
      mode: "exclude",
      reason: "Cancelled order",
      actor: { id: "72", name: "Review Admin", email: "review@example.test" },
      savedAt: "2026-10-08T12:00:00Z",
      evidenceHash: workbookReviewHash(
        orders[2] as unknown as OrderRow,
        classification,
      ),
    },
  });
  const reviewed = await getDbacWorkbookExclusions();
  assert.equal(reviewed.total, 4);
  assert.equal(reviewed.pendingCount, 3);
  assert.equal(reviewed.resolvedCount, 1);
  const resolved = reviewed.periods
    .flatMap((p) => p.orders)
    .find((o) => o.id === "3");
  assert.equal(resolved?.state, "excluded");
  assert.equal(resolved?.review?.actor.name, "Review Admin");

  calls.length = 0;
  const year = await getDbacWorkbookExclusions(2026);
  assert.equal(year.total, 1);
  assert.deepEqual(
    year.periods.map((p) => p.key),
    ["2026-P9"],
  );
  assert.deepEqual(
    calls.find((c) => c.sql.includes("LIMIT 100001"))!.values?.slice(2),
    ["2026-09-07", coverage.end],
  );
  calls.length = 0;
  assert.deepEqual(await getDbacWorkbookExclusions(2027), {
    year: 2027,
    coverage,
    total: 0,
    pendingCount: 0,
    resolvedCount: 0,
    periods: [],
  });
  assert.deepEqual(
    calls.map((c) => c.sql),
    [
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SET LOCAL statement_timeout = '15s'",
      "COMMIT",
    ],
  );
  await assert.rejects(
    getDbacWorkbookExclusions(2023),
    (error: unknown) => (error as { status?: number }).status === 400,
  );

  // Inclusion and staleness are evaluated against the current receipt and
  // classification, not against an SQL filter on unresolved decisions.
  Object.assign(orders[2].invoice_reporting, {
    workbookReview: {
      version: 1,
      orderId: "3",
      mode: "include",
      reason: "Confirmed sale",
      actor: { id: "72", name: "Review Admin", email: "review@example.test" },
      savedAt: "2026-10-08T12:00:00Z",
      evidenceHash: workbookReviewHash(
        orders[2] as unknown as OrderRow,
        classification,
      ),
    },
  });
  let states = (await getDbacWorkbookExclusions()).periods.flatMap(
    (p) => p.orders,
  );
  assert.equal(states.find((o) => o.id === "3")?.state, "included");
  classification.channel = "wholesale";
  states = (await getDbacWorkbookExclusions()).periods.flatMap((p) => p.orders);
  assert.equal(states.find((o) => o.id === "3")?.state, "pending");
  assert.equal(states.find((o) => o.id === "3")?.stale, true);
  assert.equal(states.find((o) => o.id === "3")?.channel, "wholesale");

  // An explicit user decision survives remapping; malformed workbook evidence
  // remains ignored even if it matched the SQL key-existence check.
  Object.assign(orders[2].invoice_reporting, {
    salesInclusion: {
      version: 1,
      brand: BRAND,
      shopDomain: SHOP_DOMAIN,
      orderId: "3",
      mode: "exclude",
      reason: "User excluded shipping label",
      actor: { id: "72", name: "Review Admin", email: "review@example.test" },
      savedAt: "2026-10-08T12:00:00Z",
    },
  });
  const malformed = order("7", coverage.end);
  malformed.invoice_reporting.workbookExclusion.source = "not-a-workbook";
  orders.push(malformed);
  const manual = await getDbacWorkbookExclusions();
  assert.equal(manual.total, 4);
  const manualState = manual.periods
    .flatMap((p) => p.orders)
    .find((o) => o.id === "3");
  assert.equal(manualState?.state, "excluded");
  assert.equal(manualState?.activeManualOverride, true);
  assert.equal(manualState?.stale, false);
  assert.ok(!classifiedIds.includes("7"));

  for (const code of ["42P01", "3F000", "42501"]) {
    calls.length = 0;
    categoryError = code;
    await assert.rejects(getDbacWorkbookExclusions(), (e: unknown) => {
      const error = e as Error & { status: number };
      return error.status === 503 && error.message.includes("Category mapping");
    });
    assert.equal(calls.at(-1)?.sql, "ROLLBACK");
  }
  categoryError = null;
  for (const columns of [
    [],
    orderColumns.filter((c) => c !== "invoice_reporting"),
  ]) {
    calls.length = 0;
    schemaColumns = columns;
    await assert.rejects(
      getDbacWorkbookExclusions(),
      (e: unknown) => (e as { status: number }).status === 503,
    );
    assert.equal(calls.at(-1)?.sql, "ROLLBACK");
    assert.ok(
      !calls.some((c) => c.sql.includes("FROM serving.shopify_orders")),
    );
  }
});
