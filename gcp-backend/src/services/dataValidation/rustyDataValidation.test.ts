import assert from "node:assert/strict";
import test from "node:test";

import { dataValidationEndDate } from "./rustyDataValidation.service";

test("uses the prior Los Angeles business date", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T21:00:00Z")),
    "2026-08-02",
  );
});

test("does not advance early in the UTC day", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T06:30:00Z")),
    "2026-08-01",
  );
});

test("handles month and year boundaries", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-01-01T20:00:00Z")),
    "2025-12-31",
  );
});
