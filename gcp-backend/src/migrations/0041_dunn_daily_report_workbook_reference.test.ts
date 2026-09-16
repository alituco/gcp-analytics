import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0041_dunn_daily_report_workbook_reference.sql"),
  "utf8",
);

test("workbook reference migration is transactional and versioned by batch", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS public\.dunn_daily_report_reference_batches/,
  );
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS public\.dunn_daily_report_reference_rows/,
  );
  assert.match(migration, /UNIQUE \(brand_key, source_sha256\)/);
  assert.match(
    migration,
    /CREATE UNIQUE INDEX IF NOT EXISTS dunn_daily_report_reference_batches_active_uq[\s\S]+WHERE status = 'active'/,
  );
  assert.match(migration, /manifest jsonb NOT NULL DEFAULT '\{\}'::jsonb/);
  assert.match(migration, /source_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/);
});

test("reference batches are restricted to an audited 52-week comparison window", () => {
  assert.match(migration, /comparison_through_date = report_as_of - 364/);
  assert.match(
    migration,
    /rows\.business_date <= batches\.comparison_through_date/,
  );
  assert.match(
    migration,
    /rows\.business_date >= batches\.comparison_start_date/,
  );
  assert.match(migration, /batches\.status = 'active'/);
});

test("raw workbook rows preserve lineage, duplicates, comp flags, and unmapped locations", () => {
  for (const field of [
    "source_row_number integer NOT NULL",
    "source_location text NOT NULL",
    "source_location_key text NOT NULL",
    "store_id bigint",
    "mapping_status text NOT NULL",
    "business_date date NOT NULL",
    "net_sales numeric(18, 2) NOT NULL",
    "trans_count integer NOT NULL",
    "is_comp boolean NOT NULL DEFAULT false",
  ]) {
    assert.match(migration, new RegExp(field.replace(/[()]/g, "\\$&")));
  }
  assert.match(
    migration,
    /\(mapping_status = 'mapped' AND store_id IS NOT NULL\)[\s\S]+\(mapping_status = 'unmapped' AND store_id IS NULL\)/,
  );
  assert.match(migration, /UNIQUE \(batch_id, source_row_number\)/);
  assert.doesNotMatch(
    migration,
    /UNIQUE \(batch_id, store_id, business_date\)/,
  );
});

test("the effective view aggregates mapped rows without inventing a lab store", () => {
  assert.match(
    migration,
    /CREATE OR REPLACE VIEW public\.dunn_daily_report_workbook_effective/,
  );
  assert.match(migration, /sum\(rows\.net_sales\)::numeric\(18, 2\)/);
  assert.match(migration, /sum\(rows\.trans_count\)::integer/);
  assert.match(migration, /bool_or\(rows\.is_comp\)/);
  assert.match(migration, /WHERE rows\.store_id IS NOT NULL/);
});

test("serving rows retain workbook lineage and permit per-metric workbook fallback", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS reference_batch_id bigint/);
  assert.match(migration, /dunn_daily_store_sales_reference_batch_fkey/);
  assert.equal(
    (migration.match(/'workbook_reference'::text/g) ?? []).length,
    2,
  );
});

test("the migration never changes the store comp roster outside workbook activation", () => {
  assert.doesNotMatch(
    migration,
    /UPDATE\s+public\.stores[\s\S]+SET[\s\S]+comp\s*=/i,
  );
});
