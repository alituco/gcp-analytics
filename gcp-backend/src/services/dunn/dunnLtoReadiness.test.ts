import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnLtoReadinessSql,
  evaluateDunnLtoReadiness,
  evaluateDunnLtoRangeReadiness,
  type DunnLtoDailyMetric,
  yesterdayInLosAngeles,
} from "./dunnLtoReadiness.service";

test("Dunn readiness prunes both canonical sources by restaurant and dt", () => {
  const sql = buildDunnLtoReadinessSql(
    "2025-12-01",
    "2026-01-07",
    "2026-02-07",
  );
  assert.doesNotMatch(sql, /yyyymm|plum_(?:checks|items)_latest/);
  assert.equal(
    (sql.match(/dt BETWEEN '2025-12-01' AND '2026-02-07'/g) ?? []).length,
    2,
  );
  const rankedChecks = sql.slice(
    sql.indexOf("ranked_source_checks AS"),
    sql.indexOf("latest_source_checks AS"),
  );
  assert.doesNotMatch(rankedChecks, /check_status = 'Closed'/);
  assert.match(sql, /FROM latest_source_checks[\s\S]*check_status = 'Closed'/);
});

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

function completeWeekMetrics(weekStart: string): DunnLtoDailyMetric[] {
  return Array.from({ length: 7 }, (_, offset) => {
    const businessDate = shiftDate(weekStart, offset);
    return [...sameWeekdayHistory(businessDate), metric(businessDate)];
  }).flat();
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

test("range readiness requires every day to meet the established Dunn thresholds", () => {
  const weekStart = "2026-08-03";
  const weekEnd = "2026-08-09";
  const complete = completeWeekMetrics(weekStart);

  assert.deepEqual(
    evaluateDunnLtoRangeReadiness(complete, weekStart, weekEnd),
    {
      startDate: weekStart,
      endDate: weekEnd,
      isComplete: true,
      incompleteDates: [],
    },
  );

  const partial = complete.map((value) =>
    value.businessDate === "2026-08-06"
      ? metric(value.businessDate, {
          checks: 100,
          items: 200,
          checkSites: 5,
          itemSites: 5,
        })
      : value,
  );
  assert.deepEqual(
    evaluateDunnLtoRangeReadiness(partial, weekStart, weekEnd).incompleteDates,
    ["2026-08-06"],
  );
});

test("range readiness fails closed when a source day is absent", () => {
  const weekStart = "2026-08-03";
  const weekEnd = "2026-08-09";
  const missingFriday = completeWeekMetrics(weekStart).filter(
    (value) => value.businessDate !== "2026-08-07",
  );

  const result = evaluateDunnLtoRangeReadiness(
    missingFriday,
    weekStart,
    weekEnd,
  );
  assert.equal(result.isComplete, false);
  assert.deepEqual(result.incompleteDates, ["2026-08-07"]);
});
