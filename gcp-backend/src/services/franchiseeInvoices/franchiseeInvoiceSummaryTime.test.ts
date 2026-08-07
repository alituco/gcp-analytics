import assert from "node:assert/strict";
import test from "node:test";

import { formatInvoiceRunCreatedAt } from "./franchiseeInvoiceSummaryTime";

test("formats a summer invoice run in Los Angeles daylight time", () => {
  assert.equal(
    formatInvoiceRunCreatedAt("2026-08-07T20:30:00.000Z"),
    "Aug 7, 2026 at 1:30 PM PDT",
  );
});

test("formats a winter invoice run in Los Angeles standard time", () => {
  assert.equal(
    formatInvoiceRunCreatedAt(new Date("2026-12-07T20:30:00.000Z")),
    "Dec 7, 2026 at 12:30 PM PST",
  );
});

test("rejects an invalid invoice run timestamp", () => {
  assert.throws(
    () => formatInvoiceRunCreatedAt("not-a-timestamp"),
    /must be a valid timestamp/,
  );
});
