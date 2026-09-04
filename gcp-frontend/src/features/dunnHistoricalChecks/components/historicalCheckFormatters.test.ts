import assert from "node:assert/strict";
import test from "node:test";

import { formatSourceLocalTimestamp } from "./historicalCheckFormatters";

test("formats QU wall time without applying a viewer timezone", () => {
  assert.equal(
    formatSourceLocalTimestamp("2025-12-17T23:05:12.000"),
    "Dec 17, 2025, 11:05 PM",
  );
  assert.equal(
    formatSourceLocalTimestamp("2025-06-01 00:09:00"),
    "Jun 1, 2025, 12:09 AM",
  );
});

test("does not reinterpret unexpected timestamp values", () => {
  assert.equal(formatSourceLocalTimestamp(null), "—");
  assert.equal(
    formatSourceLocalTimestamp("2025-12-17T23:05:12.000Z"),
    "2025-12-17T23:05:12.000Z",
  );
  assert.equal(
    formatSourceLocalTimestamp("2025-02-30T08:00:00"),
    "2025-02-30T08:00:00",
  );
});
