import test from "node:test";
import assert from "node:assert/strict";
import { timezones } from "../constants";

test("schedule timezone choices include Los Angeles and Dallas with daylight saving support", () => {
  assert.equal(
    timezones.find((zone) => zone.label.startsWith("Los Angeles"))?.value,
    "America/Los_Angeles",
  );
  assert.equal(
    timezones.find((zone) => zone.label.startsWith("Dallas"))?.value,
    "America/Chicago",
  );
  assert.equal(
    new Set(timezones.map((zone) => zone.value)).size,
    timezones.length,
  );
  for (const zone of timezones) {
    assert.doesNotThrow(
      () => new Intl.DateTimeFormat("en-US", { timeZone: zone.value }),
    );
  }
});
