import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import { upsertPlumDailyStoreSales } from "./plumIngestion.repo";
import { listPosStoreSourceRouting } from "./toastIngestion.repo";

const routingMigration = readFileSync(
  join(__dirname, "../migrations/0029_rusty_toast_ingestion.sql"),
  "utf8",
);
const canonicalMigration = readFileSync(
  join(
    __dirname,
    "../migrations/0030_pos_daily_canonical_and_toast_reports.sql",
  ),
  "utf8",
);

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("POS routing status includes Toast readiness fields", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(sql, /metrics\.complete_for_daily_sales/);
    assert.match(sql, /metrics\.missing_metrics/);
    return { rows: [], rowCount: 0 };
  });

  assert.deepEqual(await listPosStoreSourceRouting("rusty_taco"), []);
});

test("daily sales upsert filters inserts through effective-dated POS routing", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(sql, /^WITH incoming/);
    assert.match(sql, /incoming\.source = 'toast_pos' AND EXISTS/);
    assert.match(
      sql,
      /incoming\.source IN \('plum_pos', 'altametrics'\) AND NOT EXISTS/,
    );
    assert.match(
      sql,
      /source_period\.effective_start_date <= incoming\.business_date/,
    );
    return { rows: [], rowCount: 0 };
  });

  const result = await upsertPlumDailyStoreSales([
    {
      brandKey: "rusty_taco",
      storeId: 29,
      businessDate: "2026-08-25",
      transCount: 100,
      netSales: "1000.00",
      grossSales: "1100.00",
      tax: "50.00",
      scrapedAt: new Date("2026-08-26T12:00:00Z"),
      noData: false,
      source: "toast_pos",
    },
  ]);

  assert.deepEqual(result, []);
});

test("Toast migrations are rerunnable and keep Plum outside Toast-owned dates", () => {
  assert.match(
    routingMigration,
    /UPDATE public\.pos_store_source_periods period[\s\S]+effective_start_date = DATE '2026-08-11'/,
  );
  assert.match(
    routingMigration,
    /INSERT INTO public\.pos_store_source_periods[\s\S]+AND NOT EXISTS \([\s\S]+effective_start_date = DATE '2026-08-11'/,
  );
  assert.match(
    canonicalMigration,
    /DELETE FROM public\.pos_daily_store_sales_canonical canonical[\s\S]+canonical\.source_system <> 'toast_pos'/,
  );
  assert.match(
    canonicalMigration,
    /FROM public\.plum_daily_store_sales sales[\s\S]+WHERE sales\.source <> 'toast_pos'[\s\S]+AND NOT EXISTS \([\s\S]+period\.source_system = 'toast_pos'/,
  );
});
