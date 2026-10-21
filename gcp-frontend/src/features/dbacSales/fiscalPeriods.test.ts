import test from "node:test";
import assert from "node:assert/strict";
import {
  fiscalRange,
  fiscalHorizonPeriods,
  fiscalReportingRange,
  fiscalScopeLabel,
  matchingFiscalPeriod,
  reportingThrough,
  type FiscalCalendar,
  type FiscalPeriod,
} from "./fiscalPeriods";
import { salesQuery, shiftDays } from "./utils";
const period: FiscalPeriod = {
  key: "2026-P8",
  year: 2026,
  number: 8,
  start: "2026-08-10",
  end: "2026-09-06",
};

test("period selections cap at the last completed date and recognize exact custom period dates", () => {
  assert.deepEqual(fiscalRange(period, "2026-10-07"), {
    start: period.start,
    end: period.end,
    fiscalPeriod: period.key,
  });
  assert.equal(fiscalRange(period, "2026-08-12")!.end, "2026-08-12");
  assert.equal(matchingFiscalPeriod([period], period)?.key, "2026-P8");
  assert.equal(
    matchingFiscalPeriod([period], { start: "2026-08-11", end: period.end }),
    undefined,
  );
});

test("current PTD requests include only elapsed fiscal days in their query and cache key", () => {
  const filters = {
    ...fiscalRange(period, "2026-08-12")!,
    comparison: "yoy" as const,
    source: "all" as const,
    payments: [],
  };
  const query = salesQuery(filters);
  assert.equal(query.get("start"), "2026-08-10");
  assert.equal(query.get("end"), "2026-08-12");
  assert.equal(query.get("fiscalPeriod"), "2026-P8");
  assert.notEqual(
    query.toString(),
    salesQuery({ ...filters, ...fiscalRange(period, "2026-08-13") }).toString(),
  );
  assert.notEqual(
    query.toString(),
    salesQuery({ ...filters, ...fiscalRange(period, period.end) }).toString(),
  );
});

test("PTD includes completed days and rejects periods with no completed day", () => {
  assert.deepEqual(fiscalRange(period, period.start), {
    start: period.start,
    end: period.start,
    fiscalPeriod: period.key,
  });
  assert.equal(fiscalRange(period, "2026-08-09"), null);
  for (const through of [period.end, "2026-09-07"]) {
    assert.deepEqual(fiscalRange(period, through), {
      start: period.start,
      end: period.end,
      fiscalPeriod: period.key,
    });
  }
});

test("fiscal selection participates in request/cache identity independently of date and payment basis", () => {
  const filters = {
    start: period.start,
    end: period.end,
    comparison: "yoy" as const,
    source: "all" as const,
    payments: [],
    dateBasis: "invoice" as const,
  };
  const custom = salesQuery(filters),
    fiscal = salesQuery({ ...filters, fiscalPeriod: period.key });
  assert.notEqual(custom.toString(), fiscal.toString());
  assert.equal(fiscal.get("fiscalPeriod"), period.key);
  assert.equal(fiscal.get("dateBasis"), "invoice");
  assert.equal(fiscal.get("payments"), "");
});

function fiscalYear(
  year: number,
  start: string,
  extraWeek = false,
): FiscalPeriod[] {
  return Array.from({ length: 12 }, (_, index) => {
    const weeks = index === 11 && extraWeek ? 5 : index % 3 === 0 ? 5 : 4;
    const end = shiftDays(start, weeks * 7 - 1);
    const row = {
      key: `${year}-P${index + 1}`,
      year,
      number: index + 1,
      start,
      end,
    };
    start = shiftDays(end, 1);
    return row;
  });
}

const calendar: FiscalCalendar = {
  today: "2026-10-16",
  periods: [
    ...fiscalYear(2025, "2024-12-30", true),
    ...fiscalYear(2026, "2026-01-05"),
  ],
};
const currentPeriod = calendar.periods.find((p) => p.key === "2026-P10")!;

test("QTD and YTD start on actual fiscal boundaries and stop at yesterday", () => {
  const quarter = fiscalReportingRange(currentPeriod, calendar, "quarter");
  assert.deepEqual(quarter, {
    start: "2026-10-05",
    end: "2026-10-15",
    fiscalPeriod: "2026-P10",
    fiscalHorizon: "quarter",
  });
  const year = fiscalReportingRange(currentPeriod, calendar, "year");
  assert.deepEqual(year, {
    start: "2026-01-05",
    end: "2026-10-15",
    fiscalPeriod: "2026-P10",
    fiscalHorizon: "year",
  });
  assert.equal(
    fiscalScopeLabel(
      currentPeriod,
      fiscalHorizonPeriods(currentPeriod, calendar.periods, "quarter")!,
      quarter!,
      "quarter",
    ),
    "FY2026 · Q4 to date (P10–P12)",
  );
  assert.equal(
    fiscalScopeLabel(
      currentPeriod,
      fiscalHorizonPeriods(currentPeriod, calendar.periods, "year")!,
      year!,
      "year",
    ),
    "FY2026 · Year to date (P1–P10)",
  );
});

test("historical quarter and 53-week fiscal year retain all constituent period dates", () => {
  const p8 = calendar.periods.find((p) => p.key === "2026-P8")!;
  assert.deepEqual(fiscalReportingRange(p8, calendar, "quarter"), {
    start: "2026-07-06",
    end: "2026-10-04",
    fiscalPeriod: "2026-P8",
    fiscalHorizon: "quarter",
  });
  const prior = calendar.periods.find((p) => p.key === "2025-P10")!;
  assert.deepEqual(fiscalReportingRange(prior, calendar, "year"), {
    start: "2024-12-30",
    end: "2026-01-04",
    fiscalPeriod: "2025-P10",
    fiscalHorizon: "year",
  });
});

test("incomplete or conflicting quarter/year calendars cannot silently shorten the report", () => {
  for (const periods of [
    calendar.periods.filter((p) => p.key !== "2026-P12"),
    [...calendar.periods, currentPeriod],
    calendar.periods.map((p) =>
      p.key === "2026-P11" ? { ...p, start: shiftDays(p.start, 1) } : p,
    ),
  ]) {
    const incomplete = { ...calendar, periods };
    assert.equal(
      fiscalReportingRange(currentPeriod, incomplete, "quarter"),
      null,
    );
    assert.equal(fiscalReportingRange(currentPeriod, incomplete, "year"), null);
  }
  assert.ok(
    fiscalReportingRange(
      currentPeriod,
      { ...calendar, periods: [currentPeriod] },
      "period",
    ),
  );
});

test("identical PTD and QTD dates keep independent request and cache identities", () => {
  const filters = {
    comparison: "yoy" as const,
    source: "all" as const,
    payments: [],
  };
  const periodRange = fiscalReportingRange(currentPeriod, calendar, "period")!;
  const quarterRange = fiscalReportingRange(
    currentPeriod,
    calendar,
    "quarter",
  )!;
  assert.equal(periodRange.start, quarterRange.start);
  assert.equal(periodRange.end, quarterRange.end);
  const ptd = salesQuery({ ...filters, ...periodRange });
  const qtd = salesQuery({ ...filters, ...quarterRange });
  assert.notEqual(ptd.toString(), qtd.toString());
  assert.equal(qtd.get("fiscalHorizon"), "quarter");
});

test("October 20 reports end October 19 across period, quarter, year and query identity", () => {
  const at = {
    ...calendar,
    today: "2026-10-20",
    reportingThrough: "2026-10-19",
  };
  assert.equal(reportingThrough(at), "2026-10-19");
  for (const horizon of ["period", "quarter", "year"] as const) {
    const range = fiscalReportingRange(currentPeriod, at, horizon)!;
    assert.equal(range.end, "2026-10-19");
    const query = salesQuery({
      ...range,
      comparison: "yoy",
      source: "all",
      payments: [],
    });
    assert.equal(query.get("end"), "2026-10-19");
    assert.notEqual(
      query.toString(),
      salesQuery({
        ...range,
        end: "2026-10-20",
        comparison: "yoy",
        source: "all",
        payments: [],
      }).toString(),
    );
  }
});

test("yesterday fallback crosses month, year and daylight saving boundaries by calendar day", () => {
  for (const [today, expected] of [
    ["2026-01-01", "2025-12-31"],
    ["2026-03-01", "2026-02-28"],
    ["2026-03-09", "2026-03-08"],
    ["2026-11-02", "2026-11-01"],
  ])
    assert.equal(reportingThrough({ today }), expected);
});

test("first day of a new period has no PTD yet while its preceding period remains complete", () => {
  const firstDay = {
    ...calendar,
    today: "2026-10-05",
    reportingThrough: "2026-10-04",
  };
  assert.equal(fiscalReportingRange(currentPeriod, firstDay, "period"), null);
  assert.equal(fiscalReportingRange(currentPeriod, firstDay, "quarter"), null);
  const previous = firstDay.periods.find((p) => p.key === "2026-P9")!;
  assert.equal(
    fiscalReportingRange(previous, firstDay, "period")!.end,
    "2026-10-04",
  );
  const year = fiscalReportingRange(currentPeriod, firstDay, "year")!;
  assert.equal(year.end, "2026-10-04");
  const firstYearDay = {
    ...calendar,
    today: "2026-01-05",
    reportingThrough: "2026-01-04",
  };
  const firstPeriod = firstYearDay.periods.find((p) => p.key === "2026-P1")!;
  assert.equal(fiscalReportingRange(firstPeriod, firstYearDay, "year"), null);
});
