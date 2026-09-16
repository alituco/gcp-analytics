import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0042_dunn_qu_comma_sales_overrides.sql"),
  "utf8",
);

test("QU comma-sales overrides are transactional and limited to the three audited store-days", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);

  for (const expected of [
    [7, "2025-07-24", "3419.04", 224, "250724121326286", "1031.00"],
    [219, "2025-09-16", "3308.62", 234, "250916231129849", "1089.90"],
    [235, "2025-10-31", "2880.85", 158, "251031203126422", "1244.00"],
  ] as const) {
    const [store, date, total, traffic, checkId, omittedSales] = expected;
    assert.match(
      migration,
      new RegExp(
        `${store},\\s+DATE '${date}',\\s+${total.replace(".", "\\.")}::numeric\\(18, 2\\),\\s+${traffic},\\s+'${checkId}'::text,\\s+${omittedSales.replace(".", "\\.")}::numeric\\(18, 2\\)`,
      ),
    );
  }

  assert.match(migration, /matched_stores <> 3/);
  assert.match(migration, /ANY \(ARRAY\[7, 219, 235\]\)/);
});

test("overrides preserve audit lineage and refresh the DSR serving rows", () => {
  assert.match(
    migration,
    /QU check-detail API and Silver raw_json forensic audit, verified 2026-09-16/,
  );
  assert.match(migration, /comma-formatted sales value parsed as NULL/);
  assert.match(
    migration,
    /INSERT INTO public\.dunn_daily_store_sales_overrides/,
  );
  assert.match(migration, /ON CONFLICT \(brand_key, store_id, business_date\)/);
  assert.match(migration, /UPDATE public\.dunn_daily_store_sales final/);
  assert.equal((migration.match(/'historical_override'/g) ?? []).length, 4);
});

test("the correction does not mutate raw checks, daily scrapes, or workbook rows", () => {
  assert.doesNotMatch(migration, /UPDATE public\.dunn_check_daily_store_sales/);
  assert.doesNotMatch(migration, /UPDATE public\.plum_daily_store_sales/);
  assert.doesNotMatch(
    migration,
    /dunn_daily_report_reference_rows\s+(?:SET|WHERE)/,
  );
});
