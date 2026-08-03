import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateDunnLtoReadiness,
  type DunnLtoDailyMetric,
  yesterdayInLosAngeles,
} from "./dunnLtoReadiness.service";

function shiftDate(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function metric(
  businessDate: string,
  overrides: Partial<Omit<DunnLtoDailyMetric, "businessDate">> = {},
): DunnLtoDailyMetric {
  return {
    businessDate,
    checks: 6_000,
    items: 20_000,
    checkSites: 39,
    itemSites: 39,
    ...overrides,
  };
}

function sameWeekdayHistory(
  candidateDate: string,
  count = 8,
  overrides: Partial<Omit<DunnLtoDailyMetric, "businessDate">> = {},
) {
  return Array.from({ length: count }, (_, index) =>
    metric(shiftDate(candidateDate, -(count - index) * 7), overrides),
  );
}

test("marks a date complete when store coverage and volume meet baselines", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    [...sameWeekdayHistory(candidateDate), metric(candidateDate)],
    candidateDate,
  );

  assert.equal(result.isComplete, true);
  assert.equal(result.latestCompleteDate, candidateDate);
});

test("marks a date pending when no rows exist for it", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    sameWeekdayHistory(candidateDate),
    candidateDate,
  );

  assert.equal(result.isComplete, false);
  assert.equal(result.latestCompleteDate, "2026-07-27");
});

test("marks partial store coverage pending", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    [
      ...sameWeekdayHistory(candidateDate),
      metric(candidateDate, { checkSites: 20, itemSites: 20 }),
    ],
    candidateDate,
  );

  assert.equal(result.isComplete, false);
  assert.equal(result.latestCompleteDate, "2026-07-27");
});

test("accepts 75% store coverage and rejects coverage below it", () => {
  const candidateDate = "2026-08-03";
  const history = sameWeekdayHistory(candidateDate);

  const atThreshold = evaluateDunnLtoReadiness(
    [...history, metric(candidateDate, { checkSites: 30, itemSites: 30 })],
    candidateDate,
  );
  const belowThreshold = evaluateDunnLtoReadiness(
    [...history, metric(candidateDate, { checkSites: 29, itemSites: 29 })],
    candidateDate,
  );

  assert.equal(atThreshold.isComplete, true);
  assert.equal(belowThreshold.isComplete, false);
});

test("marks partial checks or item volume pending", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    [
      ...sameWeekdayHistory(candidateDate),
      metric(candidateDate, { checks: 2_000, items: 5_000 }),
    ],
    candidateDate,
  );

  assert.equal(result.isComplete, false);
});

test("allows a low-volume holiday with broad store coverage", () => {
  const candidateDate = "2026-07-04";
  const result = evaluateDunnLtoReadiness(
    [
      ...sameWeekdayHistory(candidateDate, 8, {
        checks: 5_600,
        items: 20_800,
        checkSites: 37,
        itemSites: 37,
      }),
      metric(candidateDate, {
        checks: 3_465,
        items: 12_867,
        checkSites: 35,
        itemSites: 35,
      }),
    ],
    candidateDate,
  );

  assert.equal(result.isComplete, true);
  assert.equal(result.latestCompleteDate, candidateDate);
});

test("fails closed when fewer than four baseline samples exist", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    [...sameWeekdayHistory(candidateDate, 3), metric(candidateDate)],
    candidateDate,
  );

  assert.equal(result.isComplete, false);
  assert.equal(result.latestCompleteDate, null);
});

test("falls back to the newest prior complete date", () => {
  const candidateDate = "2026-08-03";
  const result = evaluateDunnLtoReadiness(
    [
      ...sameWeekdayHistory(candidateDate),
      metric(candidateDate, {
        checks: 50,
        items: 150,
        checkSites: 10,
        itemSites: 9,
      }),
    ],
    candidateDate,
  );

  assert.equal(result.isComplete, false);
  assert.equal(result.latestCompleteDate, "2026-07-27");
});

test("evaluates yesterday in Los Angeles instead of UTC", () => {
  assert.equal(
    yesterdayInLosAngeles(new Date("2026-08-04T06:30:00.000Z")),
    "2026-08-02",
  );
  assert.equal(
    yesterdayInLosAngeles(new Date("2026-08-04T08:00:00.000Z")),
    "2026-08-03",
  );
});
