import test from "node:test";
import assert from "node:assert/strict";
import { comparisonPeriod, parseFilters } from "./filters";
import type { FiscalPeriod } from "./fiscalPeriods";
import {
  capReportingFilters,
  centralToday,
  REPORTING_CUTOFF_TIMEZONE,
  reportingToday,
  reportingThrough,
} from "./reportingCutoff";

const now = new Date("2026-10-20T18:00:00Z");

test("reporting stops at the previous Phoenix calendar day and preserves the requested reporting scope", () => {
  const filters = parseFilters({
    start: "2026-10-05",
    end: "2026-11-08",
    fiscalPeriod: "2026-P10",
    dateBasis: "sales",
    workbookHistory: "true",
    businessChannel: "fh_roasted",
    payments: "paid,pending,refunded",
  });
  const before = structuredClone(filters);
  Object.freeze(filters);
  assert.equal(REPORTING_CUTOFF_TIMEZONE, "America/Phoenix");
  assert.equal(reportingToday(now), "2026-10-20");
  assert.equal(centralToday(now), "2026-10-20");
  assert.equal(reportingThrough(now), "2026-10-19");
  assert.deepEqual(capReportingFilters(filters, now), {
    ...before,
    end: "2026-10-19",
  });
  assert.deepEqual(filters, before, "Capping must not mutate caller filters");
});

test("the cutoff follows Phoenix midnight even after Central and UTC advance to tomorrow", () => {
  const earlyUtc = new Date("2026-10-21T05:15:00Z");
  assert.equal(centralToday(earlyUtc), "2026-10-21");
  assert.equal(reportingToday(earlyUtc), "2026-10-20");
  assert.equal(reportingThrough(earlyUtc), "2026-10-19");
  const filters = parseFilters({ start: "2026-10-05", end: "2026-11-08" });
  assert.equal(capReportingFilters(filters, earlyUtc).end, "2026-10-19");
  const beforeMidnight = new Date("2026-10-21T06:59:59Z");
  assert.equal(reportingToday(beforeMidnight), "2026-10-20");
  assert.equal(reportingThrough(beforeMidnight), "2026-10-19");
  const midnight = new Date("2026-10-21T07:00:00Z");
  assert.equal(reportingToday(midnight), "2026-10-21");
  assert.equal(reportingThrough(midnight), "2026-10-20");
});

test("Phoenix midnight stays at 07:00 UTC across daylight saving changes and year boundaries", () => {
  for (const [instant, today, through] of [
    ["2026-03-08T06:59:59Z", "2026-03-07", "2026-03-06"],
    ["2026-03-08T07:00:00Z", "2026-03-08", "2026-03-07"],
    ["2026-03-09T06:59:59Z", "2026-03-08", "2026-03-07"],
    ["2026-03-09T07:00:00Z", "2026-03-09", "2026-03-08"],
    ["2026-11-01T06:59:59Z", "2026-10-31", "2026-10-30"],
    ["2026-11-01T07:00:00Z", "2026-11-01", "2026-10-31"],
    ["2026-11-02T06:59:59Z", "2026-11-01", "2026-10-31"],
    ["2026-11-02T07:00:00Z", "2026-11-02", "2026-11-01"],
    ["2027-01-01T06:30:00Z", "2026-12-31", "2026-12-30"],
    ["2027-01-01T07:00:00Z", "2027-01-01", "2026-12-31"],
  ]) {
    const date = new Date(instant);
    assert.equal(reportingToday(date), today, instant);
    assert.equal(reportingThrough(date), through);
  }
  assert.equal(centralToday(new Date("2027-01-01T06:30:00Z")), "2027-01-01");
});

test("completed historical ranges and an explicitly earlier end stay unchanged", () => {
  for (const end of ["2026-08-09", "2026-10-18", "2026-10-19"]) {
    const filters = parseFilters({ start: "2026-07-06", end });
    assert.deepEqual(capReportingFilters(filters, now), filters);
  }
});

test("new period, month, year and future selections with no completed day return a 400", () => {
  for (const [start, end, instant] of [
    ["2026-10-05", "2026-11-08", "2026-10-05T18:00:00Z"],
    ["2026-11-01", "2026-11-30", "2026-11-01T18:00:00Z"],
    ["2027-01-01", "2027-12-31", "2027-01-01T18:00:00Z"],
    ["2026-10-21", "2026-10-25", "2026-10-20T18:00:00Z"],
  ])
    assert.throws(
      () =>
        capReportingFilters(parseFilters({ start, end }), new Date(instant)),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { status?: number }).status === 400,
      `${start} must not fall back to a future/full period`,
    );
});

function fiscalYear(year: number, start: string, extraWeek = false) {
  let next = Date.parse(start);
  return Array.from({ length: 12 }, (_, index): FiscalPeriod => {
    const length =
      [35, 28, 28][index % 3] + (extraWeek && index === 11 ? 7 : 0);
    const period = {
      key: `${year}-P${index + 1}`,
      year,
      number: index + 1,
      start: new Date(next).toISOString().slice(0, 10),
      end: new Date(next + (length - 1) * 86_400_000)
        .toISOString()
        .slice(0, 10),
    };
    next += length * 86_400_000;
    return period;
  });
}

test("P10 period, quarter and year comparisons retain matching elapsed days after the cutoff", () => {
  const calendar = [
    ...fiscalYear(2025, "2024-12-30", true),
    ...fiscalYear(2026, "2026-01-05"),
  ];
  for (const fiscalHorizon of ["period", "quarter", "year"] as const) {
    const filters = capReportingFilters(
      parseFilters({
        fiscalPeriod: "2026-P10",
        fiscalHorizon,
        start: fiscalHorizon === "year" ? "2026-01-05" : "2026-10-05",
        end: fiscalHorizon === "period" ? "2026-11-08" : "2027-01-03",
      }),
      now,
    );
    const comparison = comparisonPeriod(filters, "yoy", calendar);
    assert.equal(filters.end, "2026-10-19");
    assert(comparison);
    assert.equal(
      Date.parse(filters.end) - Date.parse(filters.start),
      Date.parse(comparison.end) - Date.parse(comparison.start),
      `${fiscalHorizon} must compare the same number of elapsed days`,
    );
    if (fiscalHorizon !== "year")
      assert.deepEqual(comparison, {
        start: "2025-09-29",
        end: "2025-10-13",
      });
  }
});

test("generic filter parsing stays uncapped for explicit order review calculations", () => {
  const filters = parseFilters({
    start: "2026-10-20",
    end: "2026-10-20",
  });
  assert.equal(filters.start, "2026-10-20");
  assert.equal(filters.end, "2026-10-20");
});
