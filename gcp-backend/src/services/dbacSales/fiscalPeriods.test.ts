import test from "node:test";
import assert from "node:assert/strict";
import { comparisonPeriod, parseFilters } from "./filters";
import type { FiscalPeriod } from "./fiscalPeriods";

const periods: FiscalPeriod[] = [
  {
    key: "2025-P8",
    year: 2025,
    number: 8,
    start: "2025-08-04",
    end: "2025-08-31",
  },
  {
    key: "2025-P12",
    year: 2025,
    number: 12,
    start: "2025-12-01",
    end: "2026-01-04",
  },
  {
    key: "2026-P1",
    year: 2026,
    number: 1,
    start: "2026-01-05",
    end: "2026-02-08",
  },
  {
    key: "2026-P7",
    year: 2026,
    number: 7,
    start: "2026-07-06",
    end: "2026-08-09",
  },
  {
    key: "2026-P8",
    year: 2026,
    number: 8,
    start: "2026-08-10",
    end: "2026-09-06",
  },
  {
    key: "2026-P12",
    year: 2026,
    number: 12,
    start: "2026-12-07",
    end: "2027-01-03",
  },
];
const p8 = parseFilters({
  fiscalPeriod: "2026-P8",
  start: "2026-08-10",
  end: "2026-09-06",
  comparison: "yoy",
});

test("fiscal comparisons use actual year/period rows and full prior periods", () => {
  assert.deepEqual(comparisonPeriod(p8, "yoy", periods), {
    start: "2025-08-04",
    end: "2025-08-31",
  });
  assert.deepEqual(comparisonPeriod(p8, "prior", periods), {
    start: "2026-07-06",
    end: "2026-08-09",
  });
  assert.deepEqual(
    comparisonPeriod(
      {
        ...p8,
        fiscalPeriod: "2026-P12",
        start: "2026-12-07",
        end: "2027-01-03",
      },
      "yoy",
      periods,
    ),
    { start: "2025-12-01", end: "2026-01-04" },
  );
  assert.deepEqual(
    comparisonPeriod(
      {
        ...p8,
        fiscalPeriod: "2026-P1",
        start: "2026-01-05",
        end: "2026-02-08",
      },
      "prior",
      periods,
    ),
    { start: "2025-12-01", end: "2026-01-04" },
  );
});

test("period-to-date aligns elapsed days, including leap days, and caps at target period end", () => {
  assert.deepEqual(
    comparisonPeriod({ ...p8, end: "2026-08-12" }, "yoy", periods),
    { start: "2025-08-04", end: "2025-08-06" },
  );
  const calendar = [
    {
      key: "2023-P2",
      year: 2023,
      number: 2,
      start: "2023-02-06",
      end: "2023-03-05",
    },
    {
      key: "2024-P2",
      year: 2024,
      number: 2,
      start: "2024-02-05",
      end: "2024-03-03",
    },
  ];
  assert.deepEqual(
    comparisonPeriod(
      {
        ...p8,
        fiscalPeriod: "2024-P2",
        start: "2024-02-05",
        end: "2024-02-29",
      },
      "yoy",
      calendar,
    ),
    { start: "2023-02-06", end: "2023-03-02" },
  );
  const reversed = [
    { ...periods[1], start: "2025-12-01", end: "2025-12-28" },
    { ...periods[5], start: "2026-12-07", end: "2027-01-10" },
  ];
  assert.deepEqual(
    comparisonPeriod(
      {
        ...p8,
        fiscalPeriod: "2026-P12",
        start: "2026-12-07",
        end: "2027-01-06",
      },
      "yoy",
      reversed,
    ),
    { start: "2025-12-01", end: "2025-12-28" },
  );
});

test("missing calendar comparisons are unavailable and fiscal selections cannot escape their period", () => {
  assert.equal(
    comparisonPeriod(
      p8,
      "yoy",
      periods.filter((p) => p.year !== 2025),
    ),
    null,
  );
  assert.equal(
    comparisonPeriod(
      p8,
      "prior",
      periods.filter((p) => p.key !== "2026-P7"),
    ),
    null,
  );
  assert.throws(
    () => comparisonPeriod({ ...p8, start: "2026-08-11" }, "yoy", periods),
    /first day/,
  );
  assert.throws(
    () => comparisonPeriod({ ...p8, end: "2026-09-07" }, "yoy", periods),
    /selected fiscal period/,
  );
  assert.throws(
    () => comparisonPeriod({ ...p8, fiscalPeriod: "2026-P6" }, "yoy", periods),
    /selected fiscal period/,
  );
  for (const key of ["2026-P13", "2026-P0", ["2026-P8"]])
    assert.throws(
      () => parseFilters({ ...p8, fiscalPeriod: key }),
      /valid fiscal period/,
    );
  assert.deepEqual(comparisonPeriod({ ...p8, fiscalPeriod: undefined }), {
    start: "2025-08-10",
    end: "2025-09-06",
  });
});
