import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeHotColdDataStatus,
  normalizeHotColdResponse,
} from "./dunnHotColdApi";

test("normalizes snake-case API values without losing zeros", () => {
  const response = normalizeHotColdResponse({
    generated_at: "2026-09-22T12:00:00Z",
    selected_week: {
      week_start: "2026-09-14",
      week_end: "2026-09-20",
      hot_quantity: "60",
      cold_quantity: 40,
      unknown_quantity: 2,
      hot_net_sales: 300,
      cold_net_sales: "250.50",
      unknown_net_sales: 3,
      classified_line_count: 98,
      unclassified_line_count: 2,
      mapping_coverage_percent: "98",
    },
    stores: [{ store_key: "109", display_name: "Devils Lake" }],
    item_breakdown: [
      {
        item_id: "3280",
        button_name: "LBrewedCoffee",
        hot_quantity: 5,
        cold_quantity: 0,
      },
    ],
  });

  assert.equal(response.selectedWeek?.hot.quantity, 60);
  assert.equal(response.selectedWeek?.cold.netSales, 250.5);
  assert.equal(response.selectedWeek?.classifiedLineCount, 98);
  assert.equal(response.selectedWeek?.unclassifiedLineCount, 2);
  assert.equal(response.selectedWeek?.mappingCoveragePercent, 98);
  assert.deepEqual(response.stores[0], {
    storeId: "109",
    storeName: "Devils Lake",
  });
  assert.equal(response.items[0].itemName, "LBrewedCoffee");
  assert.equal(response.items[0].cold.quantity, 0);
});

test("normalizes the live camel-case aggregate contract and derives coverage", () => {
  const response = normalizeHotColdResponse({
    selectedWeek: {
      weekStart: "2026-09-14",
      weekEnd: "2026-09-20",
      hotQuantity: 10,
      coldQuantity: -2,
      unknownQuantity: 1,
      hotNetSales: 25,
      coldNetSales: -5,
      unknownNetSales: 2,
      classifiedLineCount: 18,
      unclassifiedLineCount: 2,
    },
  });

  assert.equal(response.selectedWeek?.cold.quantity, -2);
  assert.equal(response.selectedWeek?.classifiedLineCount, 18);
  assert.equal(response.selectedWeek?.unclassifiedLineCount, 2);
  assert.equal(response.selectedWeek?.mappingCoveragePercent, 90);
});

test("normalizes database-backed fiscal period selections", () => {
  const response = normalizeHotColdResponse({
    selectedPeriod: {
      periodKey: "2026-P8",
      label: "P8",
      fiscalYear: 2026,
      periodNumber: 8,
      quarterNumber: 3,
      startDate: "2026-08-10",
      endDate: "2026-09-06",
      dataStartDate: "2026-08-10",
      dataThrough: "2026-09-06",
      isComplete: true,
      hotQuantity: 80_100,
      coldQuantity: 119_520,
    },
    availablePeriods: [],
  });

  assert.equal(response.selectedPeriod?.periodKey, "2026-P8");
  assert.equal(response.selectedPeriod?.startDate, "2026-08-10");
  assert.equal(response.selectedPeriod?.endDate, "2026-09-06");
  assert.equal(response.selectedPeriod?.isComplete, true);
  assert.equal(response.selectedPeriod?.cold.quantity, 119_520);
});

test("normalizes admin refresh status and preserves zero counts", () => {
  const response = normalizeHotColdDataStatus({
    latest_publication: {
      week_start: "2026-09-14",
      week_end: "2026-09-20",
      published_at: "2026-09-22T11:02:00.000Z",
    },
    refreshable_weeks: [
      {
        week_start: "2026-09-14",
        week_end: "2026-09-20",
        fiscal_year: 2026,
        period_number: 9,
        week_number: 3,
      },
      {
        week_start: "2026-09-07",
        week_end: "2026-09-13",
        fiscal_year: 2026,
        period_number: 9,
        week_number: 2,
      },
    ],
    recent_runs: [
      {
        id: 41,
        week_start: "2026-09-14",
        week_end: "2026-09-20",
        trigger_type: "scheduled",
        status: "succeeded",
        source_day_count: 7,
        source_row_count: 9000,
        classified_row_count: 8750,
        unclassified_row_count: 0,
        started_at: "2026-09-22T11:00:00.000Z",
        finished_at: "2026-09-22T11:02:00.000Z",
        published_at: "2026-09-22T11:02:00.000Z",
      },
    ],
    schedule: {
      weekday: "Tuesday",
      time: "06:00",
      timezone: "America/Chicago",
    },
  });

  assert.equal(response.latestPublication?.weekStart, "2026-09-14");
  assert.equal(response.recentRuns[0]?.status, "succeeded");
  assert.equal(response.recentRuns[0]?.unclassifiedRowCount, 0);
  assert.equal(response.refreshableWeeks[0]?.periodNumber, 9);
  assert.equal(response.refreshableWeeks[0]?.weekNumber, 3);
});

test("preserves WTD cutoffs and weekly trend totals separately from navigation weeks", () => {
  const partial = {
    weekStart: "2026-09-21",
    weekEnd: "2026-09-27",
    dataThrough: "2026-09-23",
    isPartial: true,
    hotQuantity: 75,
    coldQuantity: 25,
  };
  const response = normalizeHotColdResponse({
    sourceThrough: "2026-09-23",
    selectedWeek: partial,
    priorWeek: null,
    availableWeeks: [{ ...partial, hotQuantity: 0, coldQuantity: 0 }],
    weeklyTrend: [partial],
  });
  assert.equal(response.selectedWeek?.dataThrough, "2026-09-23");
  assert.equal(response.selectedWeek?.isPartial, true);
  assert.equal(response.priorWeek, null);
  assert.equal(response.availableWeeks[0].hot.quantity, 0);
  assert.equal(response.weeklyTrend[0].hot.quantity, 75);
  assert.equal(response.weeklyTrend[0].isPartial, true);
});

test("supports legacy complete weeks and new daily publication status", () => {
  const response = normalizeHotColdResponse({
    selectedWeek: {
      weekStart: "2026-09-14",
      weekEnd: "2026-09-20",
    },
  });
  assert.equal(response.selectedWeek?.dataThrough, "2026-09-20");
  assert.equal(response.selectedWeek?.isPartial, false);
  const status = normalizeHotColdDataStatus({
    latestPublication: {
      weekStart: "2026-09-21",
      weekEnd: "2026-09-27",
      dataThrough: "2026-09-23",
      isPartial: true,
      publishedAt: "2026-09-24T11:00:00Z",
    },
    schedule: { weekday: "Daily", time: "06:00", timezone: "America/Chicago" },
  });
  assert.equal(status.schedule.weekday, "Daily");
  assert.equal(status.latestPublication?.dataThrough, "2026-09-23");
  assert.equal(status.latestPublication?.isPartial, true);
});
