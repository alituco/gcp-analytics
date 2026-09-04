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
      window: "Open - 11:00am",
      startHour: 0,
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
      daypart: "Dinner",
      window: "5:00pm - Close",
      startHour: 17,
      endHour: 24,
    },
  ]);

  assert.equal(getDaypartForHour("dunn_brothers", 0)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("dunn_brothers", 10)?.daypart, "Breakfast");
  assert.equal(getDaypartForHour("dunn_brothers", 11)?.daypart, "Lunch");
  assert.equal(getDaypartForHour("dunn_brothers", 13)?.daypart, "Lunch");
  assert.equal(getDaypartForHour("dunn_brothers", 14)?.daypart, "Afternoon");
  assert.equal(getDaypartForHour("dunn_brothers", 16)?.daypart, "Afternoon");
  assert.equal(getDaypartForHour("dunn_brothers", 17)?.daypart, "Dinner");
  assert.equal(getDaypartForHour("dunn_brothers", 23)?.daypart, "Dinner");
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

test("every hourly bucket resolves to exactly one configured daypart", () => {
  for (const brandKey of [
    "rusty_taco",
    "dunn_brothers",
  ] as const satisfies readonly DaypartBrandKey[]) {
    const rows = assignedHours(brandKey);
    assert.equal(rows.length, 24);
    assert.equal(
      rows.every((row) => row.daypart !== null),
      true,
    );
  }
});
