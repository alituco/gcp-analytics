import assert from "node:assert/strict";
import test from "node:test";

import type { DunnDailyReportStore } from "../../repositories/dunnDailyReport.repo";
import { dunnDailyFlashTestUtils } from "./dunnDailyFlash.service";
import {
  dunnWtdSummaryTemplateTestUtils,
  generateDunnDailyComparisonPdf,
  generateDunnWtdSummaryPdf,
} from "./dunnWtdSummary.template";

function store(
  storeIdNum: number,
  reportGroup: DunnDailyReportStore["reportGroup"],
  comp: boolean,
): DunnDailyReportStore {
  return {
    storeId: storeIdNum,
    storeIdNum,
    storeKey: String(storeIdNum),
    displayName: `Store ${storeIdNum}`,
    isActive: true,
    comp,
    reportGroup,
    displayOrder: 1,
    lastBusinessDate: "2026-08-11",
  };
}

function values(
  rows: Array<[number, string, number]>,
): Map<number, Map<string, number>> {
  const result = new Map<number, Map<string, number>>();
  for (const [storeId, date, value] of rows) {
    const byDate = result.get(storeId) ?? new Map<string, number>();
    byDate.set(date, value);
    result.set(storeId, byDate);
  }
  return result;
}

function reportData() {
  const stores = [
    store(20, "zone_2", false),
    store(236, "corporate", true),
    store(7, "zone_2", true),
    store(6, "corporate", true),
  ];
  const sales = values([
    [6, "2026-08-10", 100],
    [6, "2026-08-11", 120],
    [6, "2025-08-11", 80],
    [6, "2025-08-12", 100],
    [236, "2026-08-10", 200],
    [236, "2025-08-11", 160],
    [7, "2026-08-10", 300],
    [7, "2025-08-11", 250],
    [20, "2026-08-10", 400],
    [20, "2025-08-11", 300],
  ]);
  const traffic = values([
    [6, "2026-08-10", 20],
    [6, "2026-08-11", 20],
    [6, "2025-08-11", 20],
    [6, "2025-08-12", 20],
    [236, "2026-08-10", 20],
    [236, "2025-08-11", 20],
    [7, "2026-08-10", 30],
    [7, "2025-08-11", 25],
    [20, "2026-08-10", 40],
    [20, "2025-08-11", 30],
  ]);

  return dunnDailyFlashTestUtils.buildWtdSummary({
    asOf: "2026-08-11",
    monday: "2026-08-10",
    dates: [
      "2026-08-10",
      "2026-08-11",
      "2026-08-12",
      "2026-08-13",
      "2026-08-14",
      "2026-08-15",
      "2026-08-16",
    ],
    stores,
    systemStores: stores,
    sales,
    traffic,
    fiscal: {
      ptd: { startDate: "2026-08-10", endDate: "2026-08-11" },
      lyPtd: { startDate: "2025-08-11", endDate: "2025-08-12" },
      qtd: { startDate: "2026-07-06", endDate: "2026-08-11" },
      lyQtd: { startDate: "2025-07-07", endDate: "2025-08-12" },
      ytd: { startDate: "2026-01-05", endDate: "2026-08-11" },
      lyYtd: { startDate: "2025-01-06", endDate: "2025-08-12" },
    },
  });
}

test("WTD summary follows workbook order and separates comp from total", () => {
  const report = reportData();

  assert.equal(report.currentPeriodLabel, "2026 - 32");
  assert.equal(report.priorPeriodLabel, "2025 - 32");
  assert.deepEqual(
    report.rows.map((row) => row.label),
    [
      "Corporate",
      "006 Store 6",
      "236 Store 236",
      "All Other Stores",
      "007 Store 7",
      "020 Store 20",
      "Comp Total",
      "Total Sales",
    ],
  );

  const corporate = report.rows[0]?.metrics;
  assert.equal(corporate?.revenue.current, 420);
  assert.equal(corporate?.revenue.prior, 340);
  assert.equal(corporate?.traffic.current, 60);
  assert.equal(corporate?.checkAverage.current, 7);
  assert.equal(corporate?.revenue.changePct, 23.5294);

  const compTotal = report.rows.at(-2)?.metrics;
  const total = report.rows.at(-1)?.metrics;
  assert.equal(compTotal?.revenue.current, 720);
  assert.equal(total?.revenue.current, 1120);
  assert.equal(total?.traffic.current, 130);
});

test("WTD summary renderer produces one PDF page", async () => {
  const pdf = await generateDunnWtdSummaryPdf(reportData());
  assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
  const pageObjects = pdf
    .toString("latin1")
    .match(/\/Type\s*\/Page\b/g)?.length;
  assert.equal(pageObjects, 1);
});

test("comparison renderer centers results and bolds aggregate rows", () => {
  const report = reportData();
  const corporate = report.rows.find((row) => row.label === "Corporate");
  const storeRow = report.rows.find((row) => row.kind === "store");
  const total = report.rows.find((row) => row.label === "Total Sales");

  assert.ok(corporate);
  assert.ok(storeRow);
  assert.ok(total);

  const corporateResult = dunnWtdSummaryTemplateTestUtils.resolveDataCellStyle(
    corporate,
    {
      text: "$ 1,234",
    },
  );
  const storeResult = dunnWtdSummaryTemplateTestUtils.resolveDataCellStyle(
    storeRow,
    {
      text: "$ 567",
    },
  );
  const totalResult = dunnWtdSummaryTemplateTestUtils.resolveDataCellStyle(
    total,
    {
      text: "$ 1,801",
    },
  );

  assert.equal(corporateResult.align, "center");
  assert.equal(corporateResult.bold, true);
  assert.equal(storeResult.align, "center");
  assert.equal(Boolean(storeResult.bold), false);
  assert.equal(totalResult.align, "center");
  assert.equal(totalResult.bold, true);
});

test("daily comparison uses the selected date and same weekday prior year", async () => {
  const wtdReport = reportData();
  const report = dunnDailyFlashTestUtils.buildDailyComparisonSummary({
    asOf: "2026-08-11",
    monday: "2026-08-10",
    dates: [
      "2026-08-10",
      "2026-08-11",
      "2026-08-12",
      "2026-08-13",
      "2026-08-14",
      "2026-08-15",
      "2026-08-16",
    ],
    stores: [
      store(20, "zone_2", false),
      store(236, "corporate", true),
      store(7, "zone_2", true),
      store(6, "corporate", true),
    ],
    systemStores: [],
    sales: values([
      [6, "2026-08-11", 120],
      [6, "2025-08-12", 100],
    ]),
    traffic: values([
      [6, "2026-08-11", 20],
      [6, "2025-08-12", 10],
    ]),
    fiscal: {
      ptd: { startDate: "2026-08-10", endDate: "2026-08-11" },
      lyPtd: { startDate: "2025-08-11", endDate: "2025-08-12" },
      qtd: { startDate: "2026-07-06", endDate: "2026-08-11" },
      lyQtd: { startDate: "2025-07-07", endDate: "2025-08-12" },
      ytd: { startDate: "2026-01-05", endDate: "2026-08-11" },
      lyYtd: { startDate: "2025-01-06", endDate: "2025-08-12" },
    },
  });

  assert.equal(report.currentPeriodLabel, "8/11/2026");
  assert.equal(report.priorPeriodLabel, "8/12/2025");
  assert.equal(report.rows.at(-1)?.metrics?.revenue.current, 120);
  assert.equal(report.rows.at(-1)?.metrics?.revenue.prior, 100);
  assert.equal(report.rows.at(-1)?.metrics?.checkAverage.current, 6);
  assert.equal(report.rows.at(-1)?.metrics?.checkAverage.prior, 10);

  const pdf = await generateDunnDailyComparisonPdf(report);
  assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
  assert.notEqual(wtdReport.currentPeriodLabel, report.currentPeriodLabel);
});
