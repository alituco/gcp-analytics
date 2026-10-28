import test from "node:test";
import assert from "node:assert/strict";
import { comparisonPeriod, parseFilters } from "./filters";
import { selectedFiscalPeriod, type FiscalPeriod } from "./fiscalPeriods";

function calendarYear(year: number, start: string, extraWeek = false) {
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

const previous = calendarYear(2025, "2024-12-30");
const current = calendarYear(2026, "2025-12-29", true);
const calendar = [...previous, ...current];
const quarter = parseFilters({
  fiscalPeriod: "2026-P2",
  fiscalHorizon: "quarter",
  start: "2025-12-29",
  end: "2026-01-09",
});

test("fiscal horizons validate their enum and anchor and retain explicit period compatibility", () => {
  for (const fiscalHorizon of ["qtd", "all", "", ["quarter"], null])
    assert.throws(
      () => parseFilters({ ...quarter, fiscalHorizon }),
      /valid fiscal horizon/,
    );
  for (const fiscalHorizon of ["period", "quarter", "year"])
    assert.throws(
      () =>
        parseFilters({ ...quarter, fiscalPeriod: undefined, fiscalHorizon }),
      /Choose a fiscal period/,
    );
  assert.throws(
    () => parseFilters({ ...quarter, fiscalPeriod: "2026-Q1" }),
    /valid fiscal period/,
  );
  for (const fiscalHorizon of ["period", "quarter", "year"] as const)
    assert.equal(
      parseFilters({ ...quarter, payments: undefined, fiscalHorizon })
        .fiscalHorizon,
      fiscalHorizon,
    );
  const period = parseFilters({
    fiscalPeriod: "2026-P2",
    start: current[1].start,
    end: current[1].end,
  });
  assert.equal(period.fiscalHorizon, undefined);
  assert.deepEqual(
    comparisonPeriod({ ...period, fiscalHorizon: "period" }, "yoy", calendar),
    comparisonPeriod(period, "yoy", calendar),
  );
});

test("quarter-to-date aligns elapsed days from the quarter start and Q1 prior wraps to Q4", () => {
  assert.deepEqual(comparisonPeriod(quarter, "yoy", calendar), {
    start: "2024-12-30",
    end: "2025-01-10",
  });
  assert.deepEqual(comparisonPeriod(quarter, "prior", calendar), {
    start: "2025-09-29",
    end: "2025-10-10",
  });
  assert.deepEqual(
    comparisonPeriod({ ...quarter, end: quarter.start }, "yoy", calendar),
    { start: "2024-12-30", end: "2024-12-30" },
  );
  // The anchor can be any constituent period; its own start is not the horizon start.
  assert.equal(selectedFiscalPeriod(quarter, calendar).end, "2026-03-29");
  assert.deepEqual(
    comparisonPeriod({ ...quarter, fiscalPeriod: "2026-P3" }, "yoy", calendar),
    comparisonPeriod(quarter, "yoy", calendar),
  );
});

test("completed quarters and years retain full target horizons including differing week counts", () => {
  const q4 = {
    ...quarter,
    fiscalPeriod: "2026-P11",
    start: "2026-09-28",
    end: "2027-01-03",
  };
  assert.deepEqual(comparisonPeriod(q4, "yoy", calendar), {
    start: "2025-09-29",
    end: "2025-12-28",
  });
  assert.deepEqual(comparisonPeriod(q4, "prior", calendar), {
    start: "2026-06-29",
    end: "2026-09-27",
  });
  const year = {
    ...q4,
    fiscalHorizon: "year" as const,
    start: "2025-12-29",
  };
  for (const kind of ["prior", "yoy"] as const)
    assert.deepEqual(comparisonPeriod(year, kind, calendar), {
      start: "2024-12-30",
      end: "2025-12-28",
    });
});

test("year-to-date and leap-day ranges align elapsed days and cap shorter comparison horizons", () => {
  const year = {
    ...quarter,
    fiscalHorizon: "year" as const,
    end: "2026-03-01",
  };
  assert.deepEqual(comparisonPeriod(year, "yoy", calendar), {
    start: "2024-12-30",
    end: "2025-03-02",
  });
  assert.deepEqual(
    comparisonPeriod({ ...year, end: "2026-12-30" }, "yoy", calendar),
    { start: "2024-12-30", end: "2025-12-28" },
  );
  assert.deepEqual(
    comparisonPeriod(
      {
        ...quarter,
        fiscalPeriod: "2026-P12",
        start: "2026-09-28",
        end: "2026-12-31",
      },
      "yoy",
      calendar,
    ),
    { start: "2025-09-29", end: "2025-12-28" },
  );
  const leapCalendar = [
    ...calendarYear(2023, "2023-01-02"),
    ...calendarYear(2024, "2024-01-01"),
  ];
  for (const fiscalHorizon of ["quarter", "year"] as const)
    assert.deepEqual(
      comparisonPeriod(
        {
          ...year,
          fiscalPeriod: "2024-P2",
          fiscalHorizon,
          start: "2024-01-01",
          end: "2024-02-29",
        },
        "yoy",
        leapCalendar,
      ),
      { start: "2023-01-02", end: "2023-03-02" },
    );
});

test("selected horizons reject invalid dates, missing anchors, and incomplete or conflicting calendars", () => {
  for (const filters of [
    { ...quarter, start: "2026-01-01" },
    { ...quarter, end: "2025-12-28" },
    { ...quarter, end: "2026-03-30" },
    { ...quarter, end: "2026-02-30" },
    { ...quarter, fiscalPeriod: "2026-P4", start: "2025-12-29" },
    { ...quarter, fiscalPeriod: "2027-P1" },
  ])
    assert.throws(
      () => selectedFiscalPeriod(filters, calendar),
      (error: unknown) => (error as { status: number }).status === 400,
    );
  const p1 = current[0];
  const brokenCalendars = [
    calendar.filter((p) => p.key !== "2026-P1"),
    [...calendar, p1],
    calendar.map((p) => (p.key === p1.key ? { ...p, key: "2026-P9" } : p)),
    calendar.map((p) => (p.key === p1.key ? { ...p, end: "2026-01-31" } : p)),
    calendar.map((p) => (p.key === p1.key ? { ...p, end: "2026-02-02" } : p)),
    calendar.map((p) => (p.key === p1.key ? { ...p, end: "2025-12-01" } : p)),
    calendar.map((p) => (p.key === p1.key ? { ...p, end: "2026-02-30" } : p)),
  ];
  for (const broken of brokenCalendars)
    assert.throws(
      () => selectedFiscalPeriod(quarter, broken),
      (error: unknown) => (error as { status: number }).status === 503,
    );
  assert.throws(
    () =>
      selectedFiscalPeriod(
        { ...quarter, fiscalHorizon: "year" },
        calendar.filter((p) => p.key !== "2026-P12"),
      ),
    /calendar is incomplete/,
  );
  assert.deepEqual(
    comparisonPeriod(quarter, "yoy", [...calendar].reverse()),
    comparisonPeriod(quarter, "yoy", calendar),
  );
});

test("unavailable prior horizon evidence returns null without calendar-date substitutes", () => {
  for (const kind of ["prior", "yoy"] as const)
    assert.equal(comparisonPeriod(quarter, kind, current), null);
  const separated = [...calendarYear(2025, "2024-12-29"), ...current];
  for (const fiscalHorizon of ["quarter", "year"] as const)
    assert.equal(
      comparisonPeriod({ ...quarter, fiscalHorizon }, "prior", separated),
      null,
    );
  assert.equal(
    comparisonPeriod(
      quarter,
      "yoy",
      calendar.filter((p) => p.key !== "2025-P3"),
    ),
    null,
  );
  assert.equal(
    comparisonPeriod(
      quarter,
      "prior",
      calendar.filter((p) => p.key !== "2025-P11"),
    ),
    null,
  );
  assert.equal(
    comparisonPeriod(
      quarter,
      "yoy",
      calendar.map((p) =>
        p.key === "2025-P2" ? { ...p, start: "2025-02-04" } : p,
      ),
    ),
    null,
  );
  assert.equal(
    comparisonPeriod(
      { ...quarter, fiscalHorizon: "year" },
      "yoy",
      calendar.filter((p) => p.key !== "2025-P12"),
    ),
    null,
  );
});
