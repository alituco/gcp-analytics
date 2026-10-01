import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateDunnHotColdWeeklyRows,
  assertDunnHotColdBackfillConfirmation,
  buildDunnHotColdNavigationWeeks,
  currentMonday,
  dunnHotColdSnapshotDirectory,
  dunnHotColdWeekDataThrough,
  dunnHotColdCompleteThrough,
  dunnHotColdAnalysisWindow,
  mondayForYmd,
  validateDunnHotColdPublicationReadiness,
  validateDunnHotColdSourceReadiness,
  validateDunnHotColdOutput,
} from "./analysis.service";
import type { DunnHotColdSourceRow } from "./sourceQuery.service";
import { mapDunnHotColdAggregateRow } from "../../../repositories/dunnHotCold.repo";

test("week boundaries are Monday through Sunday", () => {
  assert.equal(mondayForYmd("2026-09-21"), "2026-09-21");
  assert.equal(mondayForYmd("2026-09-27"), "2026-09-21");
  assert.equal(mondayForYmd("2026-09-20"), "2026-09-14");
});

test("snapshot identity includes its late-source cutoff", () => {
  assert.match(
    dunnHotColdSnapshotDirectory("2026-08-10", "2026-08-16", "2026-09-21"),
    /2026-08-10_to_2026-08-16_through_2026-09-21$/,
  );
});

test("current week follows Central business time at the UTC date crossover", () => {
  assert.equal(
    currentMonday(new Date("2026-09-21T03:00:00.000Z")),
    "2026-09-14",
  );
  assert.equal(
    currentMonday(new Date("2026-09-21T05:00:00.000Z")),
    "2026-09-21",
  );
});

test("analysis windows follow the selected historical week", () => {
  assert.deepEqual(dunnHotColdAnalysisWindow("2026-04-13", 12), {
    windowStart: "2026-01-26",
    windowEnd: "2026-04-13",
  });
});

test("historical navigation keeps both older and newer published weeks", () => {
  const weeks = buildDunnHotColdNavigationWeeks([
    { weekStart: "2026-09-14" },
    { weekStart: "2026-09-07" },
    { weekStart: "2026-01-19" },
  ]);
  assert.deepEqual(
    weeks.map(({ weekStart, weekEnd }) => ({ weekStart, weekEnd })),
    [
      { weekStart: "2026-09-14", weekEnd: "2026-09-20" },
      { weekStart: "2026-09-07", weekEnd: "2026-09-13" },
      { weekStart: "2026-01-19", weekEnd: "2026-01-25" },
    ],
  );
});

function row(
  overrides: Partial<DunnHotColdSourceRow> = {},
): DunnHotColdSourceRow {
  return {
    businessDate: "2026-08-10",
    storeIdNum: 109,
    receiptKey: "109|2026-08-10|check:30714|order:30714|timeslip:1",
    itemJn: "1",
    itemId: "3280",
    itemName: "LBrewedCoffee",
    drinkName: "Brewed Coffee",
    classification: "hot",
    classificationMethod: "fixed_rule",
    quantity: 1,
    parentNetSalesCents: 369,
    modifierNetSalesCents: 0,
    sourceIngestedAt: "2026-08-11T00:00:00Z",
    ...overrides,
  };
}

test("publication validation keeps reused order numbers at different stores distinct", () => {
  const physicalRows = [
    row(),
    row({
      itemJn: "2",
      itemId: "3458",
      itemName: "LHoneySpicedLatte",
      drinkName: "Honey Spiced Latte",
      classificationMethod: "explicit_hot",
      parentNetSalesCents: 709,
    }),
    row({
      businessDate: "2026-08-14",
      storeIdNum: 120,
      receiptKey: "120|2026-08-14|check:30714|order:30714|timeslip:2",
      itemJn: "2",
      itemId: "3279",
      itemName: "MBrewedCoffee",
      parentNetSalesCents: 349,
    }),
  ];
  const metadata = validateDunnHotColdOutput(physicalRows, "2026-08-10");
  assert.equal(metadata.outputRowCount, 3);
  const weekly = aggregateDunnHotColdWeeklyRows(physicalRows);
  assert.equal(weekly.length, 3);
  assert.equal(
    weekly.reduce((sum, item) => sum + item.parentLineCount, 0),
    3,
  );
  assert.equal(
    weekly.reduce((sum, item) => sum + item.quantity, 0),
    3,
  );
  assert.equal(
    weekly.reduce(
      (sum, item) =>
        sum + item.parentNetSalesCents + item.modifierNetSalesCents,
      0,
    ),
    1427,
  );
});

test("weekly aggregation counts distinct physical receipts after line validation", () => {
  const physicalRows = [
    row(),
    row({ itemJn: "2", quantity: 2, parentNetSalesCents: 738 }),
    row({
      businessDate: "2026-08-11",
      receiptKey: "109|2026-08-11|check:30715|order:30715|timeslip:2",
      itemJn: "1",
    }),
  ];
  validateDunnHotColdOutput(physicalRows, "2026-08-10");
  const [weekly] = aggregateDunnHotColdWeeklyRows(physicalRows);
  assert.equal(weekly.parentLineCount, 3);
  assert.equal(weekly.orderCount, 2);
  assert.equal(weekly.quantity, 4);
  assert.equal(weekly.parentNetSalesCents, 1476);
  assert.equal(weekly.modifierNetSalesCents, 0);
});

test("API mapping coverage uses parent lines, not units or sales", () => {
  const aggregate = mapDunnHotColdAggregateRow(
    {
      hot_quantity: "500",
      cold_quantity: "250",
      unknown_quantity: "10000",
      hot_net_sales_cents: "100",
      cold_net_sales_cents: "100",
      unknown_net_sales_cents: "999999",
      classified_line_count: "9",
      unclassified_line_count: "1",
    },
    "2026-09-07",
    "2026-09-07",
  );
  assert.equal(aggregate.classifiedLineCount, 9);
  assert.equal(aggregate.unclassifiedLineCount, 1);
  assert.equal(aggregate.mappingCoveragePercent, 90);
});

test("publication refuses zero rows and duplicate physical item keys", () => {
  assert.throws(
    () => validateDunnHotColdOutput([], "2026-08-10"),
    /zero output rows/,
  );
  assert.throws(
    () => validateDunnHotColdOutput([row(), row()], "2026-08-10"),
    /Duplicate physical item key/,
  );
});

test("publication refuses conflicting payloads at the latest source timestamp", () => {
  assert.throws(
    () =>
      validateDunnHotColdSourceReadiness({
        sourceDayCount: 7,
        sourceRowCount: 100,
        sourceConflictingPhysicalKeyCount: 1,
        sourceMaxIngestedAt: "2026-09-21T03:00:00Z",
      }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "source_conflict" &&
      /1 physical item keys/.test(error.message),
  );
});

test("publication accepts refunds but requires finite quantities and integer cents", () => {
  const metadata = validateDunnHotColdOutput(
    [row({ quantity: -1, parentNetSalesCents: -369 })],
    "2026-08-10",
  );
  assert.equal((metadata.quantities as Record<string, number>).hot, -1);
  assert.throws(
    () =>
      validateDunnHotColdOutput(
        [row({ parentNetSalesCents: 3.5 })],
        "2026-08-10",
      ),
    /non-integer cent/,
  );
});

const completeSourceReadiness = {
  sourceDayCount: 7,
  sourceRowCount: 1_000,
  sourceConflictingPhysicalKeyCount: 0,
  sourceMaxIngestedAt: "2026-08-10T12:00:00Z",
} as const;

test("manual and scheduled publication require all seven Dunn-complete days", () => {
  const completeDailyReadiness = {
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    isComplete: true,
    incompleteDates: [],
    evaluatedAt: "2026-08-18T11:00:00Z",
  };

  assert.deepEqual(
    validateDunnHotColdPublicationReadiness({
      triggerType: "scheduled",
      sourceReadiness: completeSourceReadiness,
      dailyReadiness: completeDailyReadiness,
    }),
    {
      policy: "dunn_lto_daily",
      startDate: "2026-08-10",
      endDate: "2026-08-16",
      evaluatedAt: "2026-08-18T11:00:00Z",
    },
  );

  assert.throws(
    () =>
      validateDunnHotColdPublicationReadiness({
        triggerType: "manual",
        sourceReadiness: completeSourceReadiness,
        dailyReadiness: {
          ...completeDailyReadiness,
          isComplete: false,
          incompleteDates: ["2026-08-13"],
        },
      }),
    /2026-08-13/,
  );
  assert.throws(
    () =>
      validateDunnHotColdPublicationReadiness({
        triggerType: "manual",
        sourceReadiness: completeSourceReadiness,
      }),
    /results unavailable/,
  );
});

test("confirmed historical backfill bypasses baselines but not source integrity", () => {
  assert.throws(
    () => assertDunnHotColdBackfillConfirmation("backfill", false),
    /explicitly confirmed range/,
  );
  assert.doesNotThrow(() =>
    assertDunnHotColdBackfillConfirmation("backfill", true),
  );
  assert.deepEqual(
    validateDunnHotColdPublicationReadiness({
      triggerType: "backfill",
      sourceReadiness: completeSourceReadiness,
    }),
    { policy: "confirmed_historical_backfill" },
  );
  assert.throws(
    () =>
      validateDunnHotColdPublicationReadiness({
        triggerType: "backfill",
        sourceReadiness: {
          ...completeSourceReadiness,
          sourceDayCount: 6,
        },
      }),
    /6\/7 days/,
  );
  assert.throws(
    () =>
      validateDunnHotColdPublicationReadiness({
        triggerType: "backfill",
        sourceReadiness: {
          ...completeSourceReadiness,
          sourceConflictingPhysicalKeyCount: 1,
        },
      }),
    /conflicting rows/,
  );
});

test("WTD caps at yesterday in Central time and refuses empty Monday and future weeks", () => {
  assert.equal(
    dunnHotColdWeekDataThrough("2026-09-21", new Date("2026-09-24T11:00:00Z")),
    "2026-09-23",
  );
  assert.equal(
    dunnHotColdWeekDataThrough("2026-09-14", new Date("2026-09-24T11:00:00Z")),
    "2026-09-20",
  );
  assert.throws(
    () =>
      dunnHotColdWeekDataThrough(
        "2026-09-28",
        new Date("2026-09-28T11:00:00Z"),
      ),
    /no completed business days/,
  );
  assert.throws(
    () =>
      dunnHotColdWeekDataThrough(
        "2026-10-05",
        new Date("2026-09-24T11:00:00Z"),
      ),
    /no completed business days/,
  );
});

test("WTD completeness ends before the first missing day instead of skipping a gap", () => {
  const readiness = {
    startDate: "2026-09-21",
    endDate: "2026-09-24",
    evaluatedAt: "2026-09-25T11:00:00Z",
    isComplete: false,
    incompleteDates: ["2026-09-23"],
  };
  assert.equal(
    dunnHotColdCompleteThrough("2026-09-21", "2026-09-24", readiness),
    "2026-09-22",
  );
  assert.throws(
    () =>
      dunnHotColdCompleteThrough("2026-09-21", "2026-09-24", {
        ...readiness,
        incompleteDates: ["2026-09-21"],
      }),
    /No complete business days/,
  );
});

test("WTD source validation requires every covered day and still blocks conflicts", () => {
  validateDunnHotColdSourceReadiness(
    { ...completeSourceReadiness, sourceDayCount: 3 },
    3,
  );
  assert.throws(
    () =>
      validateDunnHotColdSourceReadiness(
        { ...completeSourceReadiness, sourceDayCount: 2 },
        3,
      ),
    /2\/3 days/,
  );
  assert.throws(
    () =>
      validateDunnHotColdSourceReadiness(
        {
          ...completeSourceReadiness,
          sourceDayCount: 3,
          sourceConflictingPhysicalKeyCount: 1,
        },
        3,
      ),
    /conflicting rows/,
  );
  assert.throws(
    () =>
      validateDunnHotColdOutput(
        [row({ businessDate: "2026-08-13" })],
        "2026-08-10",
        "2026-08-12",
      ),
    /outside/,
  );
});
