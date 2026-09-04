import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0037_dunn_historical_checks.sql"),
  "utf8",
);

test("historical-check migration is transactional and Dunn-only", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  for (const table of [
    "dunn_historical_check_import_runs",
    "dunn_historical_checks",
    "dunn_historical_check_receipts",
  ]) {
    assert.match(
      migration,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`),
    );
  }
  assert.equal(
    (migration.match(/CHECK \(brand_key = 'dunn_brothers'\)/g) ?? []).length,
    3,
  );
});

test("check identity, store scope, and import lineage are enforced", () => {
  assert.match(
    migration,
    /UNIQUE \([\s\S]+brand_key,[\s\S]+source_system,[\s\S]+source_store_id,[\s\S]+business_date,[\s\S]+source_check_id[\s\S]+\)/,
  );
  assert.match(
    migration,
    /FOREIGN KEY \(brand_key, store_id\)[\s\S]+REFERENCES public\.stores \(brand_key, id\)/,
  );
  assert.match(migration, /first_import_run_id bigint NOT NULL/);
  assert.match(migration, /last_import_run_id bigint NOT NULL/);
  assert.match(migration, /source_record_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/);
});

test("import runs distinguish checks, receipts, quarantine, and failures", () => {
  assert.match(migration, /source_kind text NOT NULL/);
  assert.match(migration, /source_kind IN \('checks', 'receipts'\)/);
  for (const counter of [
    "inserted_record_count",
    "updated_record_count",
    "quarantined_record_count",
    "failed_record_count",
  ]) {
    assert.match(
      migration,
      new RegExp(`${counter} integer NOT NULL DEFAULT 0`),
    );
  }
  assert.doesNotMatch(migration, /inserted_check_count|failed_check_count/);
});

test("exact identifiers and cursor ordering have lean B-tree indexes", () => {
  assert.doesNotMatch(migration, /search_document|USING gin|tsvector/);
  assert.match(
    migration,
    /\(brand_key, store_id, business_date DESC, id DESC\)/,
  );
  assert.match(migration, /\(brand_key, business_date DESC, id DESC\)/);
  assert.match(
    migration,
    /\(brand_key, source_check_id, business_date DESC, id DESC\)/,
  );
  assert.match(
    migration,
    /\(brand_key, reference_number, business_date DESC, id DESC\)/,
  );
  assert.match(
    migration,
    /\(brand_key, check_number, business_date DESC, id DESC\)/,
  );
});

test("receipt storage accepts canonical JSON and versioned safe source text", () => {
  assert.match(migration, /receipt_payload jsonb NOT NULL/);
  assert.match(migration, /jsonb_typeof\(receipt_payload\) = 'object'/);
  assert.match(migration, /receipt_text text/);
  assert.match(migration, /text_sanitizer_version text/);
  assert.match(migration, /dunn_historical_check_receipts_text_sanitizer_chk/);
  assert.match(migration, /octet_length\(receipt_payload::text\) <= 2097152/);
  assert.match(migration, /octet_length\(receipt_text\) <= 2097152/);
  assert.doesNotMatch(migration, /sanitized_html|<iframe|raw untrusted HTML/);
});

test("all three source check identifiers remain distinct", () => {
  assert.match(migration, /checknumbersubreport\.checkid/);
  assert.match(migration, /never substitute the non-unique ReferenceNumber/);
  assert.match(migration, /reference_number text/);
  assert.match(migration, /check_number text/);
});

test("QU fields are source-faithful and refunds stay signed in integer cents", () => {
  for (const field of [
    "check_ts timestamp without time zone",
    "terminal_name text",
    "order_type_name text",
    "order_channel_name text",
    "items_sold_count integer",
    "gross_sales_cents bigint",
    "discounts_cents bigint",
    "net_sales_cents bigint",
    "taxes_cents bigint",
    "service_charges_cents bigint",
    "tips_cents bigint",
    "amount_due_cents bigint",
    "amount_paid_cents bigint",
  ]) {
    assert.match(migration, new RegExp(field));
  }
  assert.doesNotMatch(migration, /items_sold_count\s*>=\s*0/);
  assert.doesNotMatch(migration, /gross_sales_cents\s*>=\s*0/);
  assert.doesNotMatch(migration, /opened_at|closed_at|guest_count|server_name/);
});
