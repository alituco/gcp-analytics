import assert from "node:assert/strict";
import test from "node:test";

import {
  isInvoicePayloadAuthoritative,
  shiftInvoiceDate,
} from "./backfill_plum_invoices";

test("invoice refresh lookback spans fourteen inclusive calendar days", () => {
  assert.equal(shiftInvoiceDate("2026-08-30", -13), "2026-08-17");
});

test("invoice date shifting crosses month and leap-year boundaries", () => {
  assert.equal(shiftInvoiceDate("2026-03-01", -13), "2026-02-16");
  assert.equal(shiftInvoiceDate("2024-03-01", -1), "2024-02-29");
});

test("invoice date shifting rejects malformed dates", () => {
  assert.throws(
    () => shiftInvoiceDate("08/30/2026", -13),
    /invoiceDate must be YYYY-MM-DD/,
  );
});

test("only fully parsed invoice payloads are authoritative for source removals", () => {
  assert.equal(isInvoicePayloadAuthoritative([]), true);
  assert.equal(
    isInvoicePayloadAuthoritative([
      "invoice_pk=10 receive_date=2024-12-31 coerced_to_null (< 2025-01-01)",
    ]),
    true,
  );
  assert.equal(
    isInvoicePayloadAuthoritative([
      "skipped invoice row with missing primaryKey or busiDate",
    ]),
    false,
  );
  assert.equal(
    isInvoicePayloadAuthoritative([
      "invoice_pk=10 store_mismatch payload=1 expected=2",
    ]),
    false,
  );
  assert.equal(
    isInvoicePayloadAuthoritative([
      "skipped non-object invoice line for invoice_pk=10",
    ]),
    false,
  );
  assert.equal(
    isInvoicePayloadAuthoritative([
      "skipped invoice line with missing primaryKey for invoice_pk=10",
    ]),
    false,
  );
});
