import test from "node:test";
import assert from "node:assert/strict";
import {
  datesBetween,
  mostRecentSlot,
  previousWeek,
  scheduledPaymentWindow,
  validateSchedule,
  validDate,
  scheduledInstant,
  type ScheduleSettings,
} from "../jobs/weeklySchedule";

const settings: ScheduleSettings = {
  enabled: false,
  weekday: 1,
  timeLocal: "10:00",
  timezone: "America/Phoenix",
};
test("one-time dry runs use the selected timezone and reject ambiguous or past times", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  assert.equal(
    scheduledInstant("2026-09-15", "10:00", "America/Phoenix", now),
    "2026-09-15T17:00:00.000Z",
  );
  assert.equal(
    scheduledInstant("2026-09-15", "10:00", "America/New_York", now),
    "2026-09-15T14:00:00.000Z",
  );
  assert.throws(
    () => scheduledInstant("2026-03-08", "02:30", "America/New_York", now),
    /skipped or repeated/,
  );
  assert.throws(
    () => scheduledInstant("2026-11-01", "01:30", "America/New_York", now),
    /skipped or repeated/,
  );
  assert.throws(
    () => scheduledInstant("2025-12-31", "10:00", "UTC", now),
    /future/,
  );
  assert.throws(() => scheduledInstant("2026-09-15", "25:00", "UTC", now));
});
test("schedule accepts explicit enabled, weekday, time and timezone", () => {
  assert.deepEqual(validateSchedule(settings), settings);
  for (const patch of [
    { enabled: "true" },
    { weekday: 7 },
    { weekday: -1 },
    { weekday: 1.5 },
    { timeLocal: "24:00" },
    { timeLocal: "9:00" },
    { timezone: "invalid-zone" },
  ])
    assert.throws(() => validateSchedule({ ...settings, ...patch }));
});
test("date ranges are strict, inclusive and bounded", () => {
  assert.deepEqual(datesBetween("2026-09-01", "2026-09-03"), [
    "2026-09-01",
    "2026-09-02",
    "2026-09-03",
  ]);
  assert.equal(datesBetween("2026-01-01", "2026-01-31").length, 31);
  assert.throws(() => datesBetween("2026-01-01", "2026-02-01"));
  assert.throws(() => datesBetween("2026-09-02", "2026-09-01"));
  for (const date of [
    "2026-02-29",
    "2026-02-30",
    "2026-13-01",
    "9/1/2026",
    undefined,
  ])
    assert.throws(() => validDate(date));
  assert.equal(validDate("2024-02-29"), "2024-02-29");
});
test("weekly slot waits for local time, then remains the same throughout that week", () => {
  assert.equal(
    mostRecentSlot(new Date("2026-09-14T16:59:00Z"), settings),
    "2026-09-07",
  );
  assert.equal(
    mostRecentSlot(new Date("2026-09-14T17:00:00Z"), settings),
    "2026-09-14",
  );
  assert.equal(
    mostRecentSlot(new Date("2026-09-20T23:59:00Z"), settings),
    "2026-09-14",
  );
});
test("weekly range is the previous fully completed Monday through Sunday", () => {
  assert.deepEqual(previousWeek("2026-09-14"), {
    startDate: "2026-09-07",
    endDate: "2026-09-13",
  });
  assert.deepEqual(previousWeek("2026-09-20"), {
    startDate: "2026-09-07",
    endDate: "2026-09-13",
  });
  assert.deepEqual(previousWeek("2026-01-01"), {
    startDate: "2025-12-22",
    endDate: "2025-12-28",
  });
});
test("scheduled payment window includes the slot day and previous week", () => {
  assert.deepEqual(scheduledPaymentWindow("2026-09-22"), {
    startDate: "2026-09-14",
    endDate: "2026-09-22",
  });
  assert.deepEqual(scheduledPaymentWindow("2026-09-14"), {
    startDate: "2026-09-07",
    endDate: "2026-09-14",
  });
  assert.deepEqual(scheduledPaymentWindow("2026-09-20"), {
    startDate: "2026-09-07",
    endDate: "2026-09-20",
  });
  assert.deepEqual(scheduledPaymentWindow("2026-01-01"), {
    startDate: "2025-12-22",
    endDate: "2026-01-01",
  });
  assert.equal(datesBetween("2026-09-14", "2026-09-22").length, 9);
});
test("DST spring gap becomes due after skipped wall time; fall fold shares a slot", () => {
  const spring = {
    ...settings,
    weekday: 0,
    timeLocal: "02:30",
    timezone: "America/New_York",
  };
  assert.equal(
    mostRecentSlot(new Date("2026-03-08T06:59:00Z"), spring),
    "2026-03-01",
  );
  assert.equal(
    mostRecentSlot(new Date("2026-03-08T07:00:00Z"), spring),
    "2026-03-08",
  );
  const fall = { ...spring, timeLocal: "01:30" };
  assert.equal(
    mostRecentSlot(new Date("2026-11-01T05:30:00Z"), fall),
    "2026-11-01",
  );
  assert.equal(
    mostRecentSlot(new Date("2026-11-01T06:30:00Z"), fall),
    "2026-11-01",
  );
});
