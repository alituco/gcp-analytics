import { strict as assert } from "node:assert";
import test from "node:test";
import { hourlyDayCount, validHourlyWeekday } from "./hourlyWeekday";

test("counts matching business dates inclusively, including partial weeks", () => {
  assert.equal(hourlyDayCount("2026-11-09", "2026-11-16"), 8);
  assert.equal(hourlyDayCount("2026-11-09", "2026-11-16", 1), 2);
  assert.equal(hourlyDayCount("2026-11-09", "2026-11-16", 0), 1);
  assert.equal(hourlyDayCount("2026-11-09", "2026-11-09", 0), 0);
  assert.equal(hourlyDayCount("2026-11-09", "2026-11-09", 1), 1);
  for (const invalid of ["7", "", null, ["1"], "-1", "1.5"])
    assert.equal(validHourlyWeekday(invalid), false);
});
