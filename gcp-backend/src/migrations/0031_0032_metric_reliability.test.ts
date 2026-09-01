import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const invoiceBaseline = readFileSync(
  join(__dirname, "0031_plum_invoice_history_baseline.sql"),
  "utf8",
);
const reliabilityFoundation = readFileSync(
  join(__dirname, "0032_metric_reliability_foundation.sql"),
  "utf8",
);

function countMatches(value: string, pattern: RegExp): number {
  return value.match(pattern)?.length ?? 0;
}

test("invoice baseline is transactional and reproducible on a fresh database", () => {
  assert.equal(countMatches(invoiceBaseline, /^BEGIN;/gm), 1);
  assert.equal(countMatches(invoiceBaseline, /^COMMIT;/gm), 1);
  assert.match(
    invoiceBaseline,
    /CREATE TABLE IF NOT EXISTS public\.plum_daily_store_invoices/,
  );
  assert.match(
    invoiceBaseline,
    /CREATE TABLE IF NOT EXISTS public\.plum_daily_store_invoice_items/,
  );
  assert.match(
    invoiceBaseline,
    /CREATE TABLE IF NOT EXISTS public\.plum_store_invoice_suppliers/,
  );
  assert.match(
    invoiceBaseline,
    /CREATE TABLE IF NOT EXISTS public\.plum_invoice_ingestion_runs/,
  );
  assert.match(
    invoiceBaseline,
    /CREATE UNIQUE INDEX IF NOT EXISTS stores_brand_id_uq/,
  );
});

test("invoice headers and items preserve authoritative source history", () => {
  for (const table of [
    "plum_daily_store_invoices",
    "plum_daily_store_invoice_items",
  ]) {
    const tablePattern = new RegExp(
      `CREATE TABLE IF NOT EXISTS public\\.${table}[^;]+source_active boolean NOT NULL DEFAULT true[^;]+last_seen_invoice_run_id bigint[^;]+source_removed_at timestamptz`,
      "s",
    );
    assert.match(invoiceBaseline, tablePattern);
  }
  assert.match(
    invoiceBaseline,
    /WHERE no_data = false AND source_active = true/,
  );
});

test("metric reliability migration is transactional and creates every contract table", () => {
  assert.equal(countMatches(reliabilityFoundation, /^BEGIN;/gm), 1);
  assert.equal(countMatches(reliabilityFoundation, /^COMMIT;/gm), 1);
  for (const table of [
    "store_metric_source_periods",
    "metric_quality_policies",
    "metric_ingestion_store_observations",
    "metric_quality_attestations",
  ]) {
    assert.match(
      reliabilityFoundation,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`),
    );
  }
  assert.match(
    reliabilityFoundation,
    /reject_overlapping_store_metric_source_periods/,
  );
  assert.match(
    reliabilityFoundation,
    /reject_overlapping_metric_quality_policies/,
  );
});

test("policy seed columns are unique and encode the approved thresholds", () => {
  const match = reliabilityFoundation.match(
    /INSERT INTO public\.metric_quality_policies \(([^)]+)\)\s*SELECT/s,
  );
  assert.ok(match?.[1], "policy seed column list must be present");
  const columns = match[1]
    .split(",")
    .map((column) => column.trim())
    .filter(Boolean);
  assert.equal(new Set(columns).size, columns.length);
  assert.deepEqual(columns, [
    "brand_key",
    "metric_type",
    "policy_version",
    "effective_start_date",
    "complete_coverage_ratio",
    "partial_coverage_ratio",
    "freshness_lag_days",
    "max_contiguous_gap_days",
    "minimum_peer_stores",
    "minimum_quartile_stores",
    "invoice_activity_window_days",
    "finalization_lag_days",
    "metadata",
  ]);
  assert.match(reliabilityFoundation, /0\.95,\s*0\.80,\s*2,\s*2,\s*5,\s*8,/s);
  assert.match(
    reliabilityFoundation,
    /metric\.metric_type = 'invoice_purchases' THEN 14/,
  );
});

test("seeds known source exceptions without treating them as zero", () => {
  assert.match(
    reliabilityFoundation,
    /store_key = '3959' THEN DATE '2026-08-10'/,
  );
  assert.match(
    reliabilityFoundation,
    /DATE '2026-08-11',[\s\S]+sales_source_changed_labor_not_connected/,
  );
  assert.match(
    reliabilityFoundation,
    /store_key IN \('3825', '3852', '3856', '3971'\) THEN 'unverified'/,
  );
  assert.match(
    reliabilityFoundation,
    /'invoice_purchases',[\s\S]+?'not_supported',[\s\S]+?Dunn invoice history is not currently ingested/,
  );
});
