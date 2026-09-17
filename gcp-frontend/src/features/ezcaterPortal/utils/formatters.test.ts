import assert from "node:assert/strict";
import { test } from "node:test";
import { amount, previousWeek, timestamp } from "./formatters";

test("previous-week defaults use Phoenix dates, even across UTC midnight", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-09-14T01:00:00Z"),
  });
  assert.deepEqual(previousWeek(), {
    startDate: "2026-08-31",
    endDate: "2026-09-06",
  });
  t.mock.timers.setTime(new Date("2026-09-14T07:00:00Z").getTime());
  assert.deepEqual(previousWeek(), {
    startDate: "2026-09-07",
    endDate: "2026-09-13",
  });
});

test("amounts preserve unknown values rather than misrepresenting them as zero", () => {
  assert.equal(amount("1234.56"), "$1,234.56");
  assert.equal(amount("0"), "$0.00");
  assert.equal(amount("-12.34"), "-$12.34");
  assert.equal(amount(""), "");
  assert.equal(amount("unknown"), "unknown");
});

test("timestamps preserve missing and invalid states and display Phoenix time", () => {
  assert.equal(timestamp(null), "Not yet");
  assert.equal(timestamp("invalid"), "Unavailable");
  assert.equal(timestamp("2026-09-14T17:00:00Z"), "Sep 14, 10:00 AM");
});
