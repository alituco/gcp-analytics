import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { DunnHotColdRawSourceRow } from "./sourceQuery.service";

const testRequire = createRequire(__filename);
function stub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

let incompleteDates: string[] = [];
let published: Array<{
  weekStart: string;
  metadata: Record<string, unknown>;
  rows: Array<{ quantity: number }>;
}> = [];
let extractions: Array<{
  startDate: string;
  endDate: string;
  directory: string;
  sourceThroughDate: string;
}> = [];
let rawRows: DunnHotColdRawSourceRow[] = [];
let requestedRange: { startDate: string; endDate: string } | null = null;
let fiscalPeriods: Array<
  import("../../../repositories/dunnHotCold.repo").DunnHotColdFiscalPeriod
> = [];
let emptySelection = false;
let analysisWindow: { windowStart: string; windowEnd: string } | null = null;
const aggregate = {
  key: "2026-09-21",
  label: "2026-09-21",
  hotQuantity: 10,
  coldQuantity: 5,
  unknownQuantity: 0,
  hotNetSales: 30,
  coldNetSales: 20,
  unknownNetSales: 0,
  classifiedLineCount: 15,
  unclassifiedLineCount: 0,
  mappingCoveragePercent: 100,
};

stub("../../../repositories/dunnHotCold.repo", {
  getPublishedDunnHotColdRuleSet: async () => ({
    id: 1,
    contentHash: "a".repeat(64),
    effectiveStartDate: "2026-01-01",
    effectiveEndDate: null,
    rules: [
      {
        itemId: "3280",
        buttonName: "LBrewedCoffee",
        drinkName: "Brewed Coffee",
        classification: "hot",
      },
    ],
  }),
  clearStaleDunnHotColdRuns: async () => 0,
  createDunnHotColdRefreshRun: async () => 1,
  failDunnHotColdRefreshRun: async () => undefined,
  publishDunnHotColdWeek: async (input: (typeof published)[number]) => {
    published.push(input);
  },
  listDunnHotColdAvailableWeeks: async () => [
    {
      weekStart: "2026-09-21",
      refreshRunId: "41",
      generatedAt: "2026-09-24T11:00:00Z",
      dataThrough: "2026-09-23",
      isPartial: true,
    },
    {
      weekStart: "2026-09-14",
      refreshRunId: "40",
      generatedAt: "2026-09-24T11:00:00Z",
      dataThrough: "2026-09-20",
      isPartial: false,
    },
  ],
  listDunnHotColdFiscalPeriods: async () => fiscalPeriods,
  listDunnHotColdStores: async () => [{ storeId: 109, storeName: "Store 109" }],
  getDunnHotColdAnalysisData: async (input: typeof analysisWindow) => {
    analysisWindow = input;
    return {
      totals: aggregate,
      weeks: emptySelection
        ? []
        : [{ ...aggregate, key: "2026-09-14" }, aggregate],
      periods: [],
      items: [],
      stores: [],
    };
  },
});
stub("./snapshot.service", {
  extractDunnHotColdSnapshot: async (input: (typeof extractions)[number]) => {
    extractions.push(input);
  },
  validateDunnHotColdSnapshot: async () => ({
    schemaVersion: 2,
    weeks: [
      {
        weekStart: "2026-09-21",
        sha256: "b".repeat(64),
        rowCount: rawRows.length,
      },
    ],
  }),
  readDunnHotColdSnapshotWeek: async () => rawRows,
});
stub("../dunnLtoReadiness.service", {
  getDunnLtoRangeReadiness: async (startDate: string, endDate: string) => {
    requestedRange = { startDate, endDate };
    return {
      startDate,
      endDate,
      incompleteDates,
      isComplete: incompleteDates.length === 0,
      evaluatedAt: "2026-09-24T11:00:00Z",
    };
  },
});
const service = testRequire(
  "./analysis.service",
) as typeof import("./analysis.service");

function sourceRow(businessDate: string): DunnHotColdRawSourceRow {
  return {
    businessDate,
    storeIdNum: 109,
    checkNum: "1",
    orderNum: "1",
    timeslipId: "1",
    itemJn: "1",
    parentJn: null,
    itemId: "3280",
    itemName: "LBrewedCoffee",
    quantity: 1,
    netSalesCents: 369,
    sourceIngestedAt: "2026-09-24T10:00:00Z",
  };
}

test.beforeEach(() => {
  incompleteDates = [];
  published = [];
  extractions = [];
  requestedRange = null;
  analysisWindow = null;
  fiscalPeriods = [];
  emptySelection = false;
  rawRows = ["2026-09-21", "2026-09-22", "2026-09-23"].map(sourceRow);
});

test("daily refresh publishes only WTD complete days and extracts fresh same-day attempts", async () => {
  const input = {
    weekStarts: ["2026-09-21"],
    triggerType: "scheduled" as const,
    now: new Date("2026-09-24T11:00:00Z"),
  };
  await service.refreshDunnHotColdWeeks(input);
  assert.deepEqual(requestedRange, {
    startDate: "2026-09-21",
    endDate: "2026-09-23",
  });
  assert.equal(extractions[0].endDate, "2026-09-23");
  assert.equal(extractions[0].sourceThroughDate, "2026-09-24");
  assert.equal(published[0].metadata.dataThrough, "2026-09-23");
  assert.equal(published[0].metadata.isPartial, true);
  assert.equal(published[0].rows[0].quantity, 3);
  await service.refreshDunnHotColdWeeks(input);
  assert.notEqual(extractions[0].directory, extractions[1].directory);
});

test("late yesterday retains the contiguous earlier WTD instead of including incomplete rows", async () => {
  incompleteDates = ["2026-09-23"];
  await service.refreshDunnHotColdWeeks({
    weekStarts: ["2026-09-21"],
    now: new Date("2026-09-24T11:00:00Z"),
  });
  assert.equal(published[0].metadata.dataThrough, "2026-09-22");
  assert.equal(published[0].rows[0].quantity, 2);
});

test("Monday with no completed business date never extracts or publishes an empty week", async () => {
  await assert.rejects(
    service.refreshDunnHotColdWeeks({
      weekStarts: ["2026-09-21"],
      now: new Date("2026-09-21T11:00:00Z"),
    }),
    /no completed business days/,
  );
  assert.equal(extractions.length, 0);
  assert.equal(published.length, 0);
});

test("an incomplete first business day keeps the existing publication untouched", async () => {
  incompleteDates = ["2026-09-21"];
  await assert.rejects(
    service.refreshDunnHotColdWeeks({
      weekStarts: ["2026-09-21"],
      now: new Date("2026-09-24T11:00:00Z"),
    }),
    service.DunnHotColdBatchRefreshError,
  );
  assert.equal(published.length, 0);
});

test("API returns actual weekly chart aggregates, real WTD cutoff, and no full-week comparison", async () => {
  const result = await service.getDunnHotColdAnalysis({
    storeIds: [109],
    availableStoreIds: [109],
    weeks: 12,
  });
  assert.deepEqual(
    analysisWindow && {
      windowStart: analysisWindow.windowStart,
      windowEnd: analysisWindow.windowEnd,
    },
    { windowStart: "2026-07-06", windowEnd: "2026-09-21" },
  );
  assert.equal(result.selectedWeek.isPartial, true);
  assert.equal(result.sourceThrough, "2026-09-23");
  assert.equal(result.priorWeek, null);
  assert.equal(result.latestCompletedWeek, "2026-09-14");
  assert.equal(result.weeklyTrend.length, 2);
  assert.equal(result.weeklyTrend[1].hotQuantity, 10);
  assert.equal(result.weeklyTrend[1].dataThrough, "2026-09-23");
  assert.equal(result.availableWeeks[0].isPartial, true);
});

test("an empty store selection in a historical period keeps that historical week anchor", async () => {
  fiscalPeriods = [
    {
      periodKey: "2026-P8",
      fiscalYear: 2026,
      periodNumber: 8,
      quarterNumber: 3,
      startDate: "2026-07-27",
      endDate: "2026-08-23",
      firstPublishedWeek: "2026-07-27",
      lastPublishedWeek: "2026-08-17",
      dataThrough: "2026-08-23",
      isComplete: true,
      generatedAt: "2026-09-24T11:00:00Z",
    },
  ];
  emptySelection = true;
  const result = await service.getDunnHotColdAnalysis({
    storeIds: [109],
    availableStoreIds: [109],
    weeks: 12,
    periodStart: "2026-07-27",
  });
  assert.equal(result.selectedWeek.weekStart, "2026-08-17");
  assert.equal(result.selectedWeek.dataThrough, "2026-08-23");
  assert.equal(result.sourceThrough, "2026-08-23");
});
