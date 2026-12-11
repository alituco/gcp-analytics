import assert from "node:assert/strict";
import test from "node:test";

import {
  DAYPART_PROFILES,
  getDaypartForHour,
  type DaypartBrandKey,
} from "./daypartProfiles";

function assignedHours(brandKey: DaypartBrandKey) {
  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    daypart: getDaypartForHour(brandKey, hour)?.daypart ?? null,
  }));
}

test("Dunn uses the approved four-part operating-day profile", () => {
  assert.deepEqual(DAYPART_PROFILES.dunn_brothers, [
    {
      daypart: "Breakfast",
      window: "5:00am - 11:00am",
      startHour: 5,
      endHour: 11,
    },
    {
      daypart: "Lunch",
      window: "11:00am - 2:00pm",
      startHour: 11,
      endHour: 14,
    },
    {
      daypart: "Afternoon",
      window: "2:00pm - 5:00pm",
      startHour: 14,
      endHour: 17,
    },
    {
      daypart: "Closing",
      window: "5:00pm - 7:00pm",
      startHour: 17,
      endHour: 19,
    },
  ]);

  assert.equal(getDaypartForHour("dunn_brothers", 0), null);
  assert.equal(getDaypartForHour("dunn_brothers", 4), null);
  assert.equal(getDaypartForHour("dunn_brothers", 5)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("dunn_brothers", 10)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("dunn_brothers", 11)?.daypart, "Lunch");
  assert.equal(getDaypartForHour("dunn_brothers", 13)?.daypart, "Lunch");
  assert.equal(getDaypartForHour("dunn_brothers", 14)?.daypart, "Afternoon");
  assert.equal(getDaypartForHour("dunn_brothers", 16)?.daypart, "Afternoon");
  assert.equal(getDaypartForHour("dunn_brothers", 17)?.daypart, "Closing");
  assert.equal(getDaypartForHour("dunn_brothers", 18)?.daypart, "Closing");
  assert.equal(getDaypartForHour("dunn_brothers", 19), null);
  assert.equal(getDaypartForHour("dunn_brothers", 23), null);
});

test("Rusty keeps its existing five-part profile", () => {
  assert.deepEqual(
    DAYPART_PROFILES.rusty_taco.map(({ daypart, startHour, endHour }) => ({
      daypart,
      startHour,
      endHour,
    })),
    [
      { daypart: "Breakfast", startHour: 5, endHour: 10 },
      { daypart: "Lunch", startHour: 10, endHour: 14 },
      { daypart: "Afternoon", startHour: 14, endHour: 17 },
      { daypart: "Dinner", startHour: 17, endHour: 21 },
      { daypart: "Late Night", startHour: 21, endHour: 5 },
    ],
  );

  assert.equal(getDaypartForHour("rusty_taco", 4)?.daypart, "Late Night");
  assert.equal(getDaypartForHour("rusty_taco", 5)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("rusty_taco", 9)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("rusty_taco", 10)?.daypart, "Lunch");
  assert.equal(getDaypartForHour("rusty_taco", 14)?.daypart, "Afternoon");
  assert.equal(getDaypartForHour("rusty_taco", 17)?.daypart, "Dinner");
  assert.equal(getDaypartForHour("rusty_taco", 21)?.daypart, "Late Night");
});

test("Rusty covers every hour while Dunn intentionally excludes off-hours", () => {
  const rustyRows = assignedHours("rusty_taco");
  assert.equal(rustyRows.length, 24);
  assert.equal(
    rustyRows.every((row) => row.daypart !== null),
    true,
  );

  const dunnRows = assignedHours("dunn_brothers");
  assert.deepEqual(
    dunnRows.filter((row) => row.daypart === null).map((row) => row.hour),
    [0, 1, 2, 3, 4, 19, 20, 21, 22, 23],
  );
});

test("MOOYAH dayparts cover lunch through 10pm dinner", () => {
  assert.deepEqual(
    DAYPART_PROFILES.mooyah.map(({ daypart, startHour, endHour }) => ({
      daypart,
      startHour,
      endHour,
    })),
    [
      { daypart: "Lunch", startHour: 10, endHour: 14 },
      { daypart: "Afternoon", startHour: 14, endHour: 17 },
      { daypart: "Dinner", startHour: 17, endHour: 22 },
    ],
  );
  assert.equal(getDaypartForHour("mooyah", 9), null);
  assert.equal(getDaypartForHour("mooyah", 21)?.daypart, "Dinner");
  assert.equal(getDaypartForHour("mooyah", 22), null);
});
