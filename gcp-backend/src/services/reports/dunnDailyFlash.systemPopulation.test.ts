import assert from "node:assert/strict";
import test from "node:test";

import type { DunnDailyReportStore } from "../../repositories/dunnDailyReport.repo";
import { dunnDailyFlashTestUtils } from "./dunnDailyFlash.service";

function store(
  storeIdNum: number,
  options: {
    reportGroup: DunnDailyReportStore["reportGroup"];
    displayOrder: number | null;
    comp: boolean;
  },
): DunnDailyReportStore {
  return {
    storeId: storeIdNum,
    storeIdNum,
    storeKey: String(storeIdNum),
    displayName: `Store ${storeIdNum}`,
    isActive: true,
    comp: options.comp,
    reportGroup: options.reportGroup,
    displayOrder: options.displayOrder,
    lastBusinessDate: "2026-08-10",
  };
}

test("System YTD retains sales from a store omitted from current detail rows", () => {
  const selectedStore = store(1, {
    reportGroup: "corporate",
    displayOrder: 1,
    comp: true,
  });
  const historicalSystemStore = store(2, {
    reportGroup: null,
    displayOrder: null,
    comp: false,
  });
  const values = new Map([
    [
      1,
      new Map([
        ["2026-01-05", 500],
        ["2026-08-10", 100],
        ["2025-01-06", 400],
        ["2025-08-11", 80],
      ]),
    ],
    [
      2,
      new Map([
        ["2026-02-01", 200],
        ["2025-02-02", 300],
      ]),
    ],
  ]);
  const report = dunnDailyFlashTestUtils.buildReport(
    {
      asOf: "2026-08-10",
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
      stores: [selectedStore],
      systemStores: [selectedStore, historicalSystemStore],
      sales: values,
      traffic: new Map(),
      fiscal: {
        ptd: { startDate: "2026-08-10", endDate: "2026-08-10" },
        lyPtd: { startDate: "2025-08-11", endDate: "2025-08-11" },
        qtd: { startDate: "2026-07-06", endDate: "2026-08-10" },
        lyQtd: { startDate: "2025-07-07", endDate: "2025-08-11" },
        ytd: { startDate: "2026-01-05", endDate: "2026-08-10" },
        lyYtd: { startDate: "2025-01-06", endDate: "2025-08-11" },
      },
    },
    "net_sales",
  );

  assert.equal(report.summary[0]?.label, "System Sales");
  assert.equal(report.summary[0]?.ytd.sales, 800);
  assert.equal(report.summary[1]?.label, "Comp Sales");
  assert.equal(report.summary[1]?.ytd.sales, 600);
  assert.equal(report.stores.length, 1);
});
