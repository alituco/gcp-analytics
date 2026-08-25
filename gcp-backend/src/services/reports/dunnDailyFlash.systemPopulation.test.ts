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

test("Dunn sales and traffic summaries place the seven-store Brand Health row after Zone 2", () => {
  const brandHealthStores = [
    store(219, { reportGroup: "zone_1", displayOrder: 1, comp: true }),
    store(7, { reportGroup: "zone_2", displayOrder: 1, comp: true }),
    store(20, { reportGroup: "zone_2", displayOrder: 2, comp: true }),
    store(22, { reportGroup: "zone_2", displayOrder: 3, comp: true }),
    store(23, { reportGroup: "zone_2", displayOrder: 4, comp: true }),
    store(41, { reportGroup: "zone_2", displayOrder: 5, comp: true }),
    store(238, { reportGroup: "zone_2", displayOrder: 6, comp: true }),
  ];
  const otherStore = store(33, {
    reportGroup: "zone_1",
    displayOrder: 2,
    comp: true,
  });
  const values = new Map<number, Map<string, number>>();
  for (const brandHealthStore of brandHealthStores) {
    values.set(
      brandHealthStore.storeIdNum,
      new Map([
        ["2026-08-10", 100],
        ["2025-08-11", 80],
      ]),
    );
  }
  values.set(
    otherStore.storeIdNum,
    new Map([
      ["2026-08-10", 1_000],
      ["2025-08-11", 1_000],
    ]),
  );

  const context = {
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
    stores: [...brandHealthStores, otherStore],
    systemStores: [...brandHealthStores, otherStore],
    sales: values,
    traffic: values,
    fiscal: {
      ptd: { startDate: "2026-08-10", endDate: "2026-08-10" },
      lyPtd: { startDate: "2025-08-11", endDate: "2025-08-11" },
      qtd: { startDate: "2026-07-06", endDate: "2026-08-10" },
      lyQtd: { startDate: "2025-07-07", endDate: "2025-08-11" },
      ytd: { startDate: "2026-01-05", endDate: "2026-08-10" },
      lyYtd: { startDate: "2025-01-06", endDate: "2025-08-11" },
    },
  };

  for (const metric of ["net_sales", "traffic"] as const) {
    const report = dunnDailyFlashTestUtils.buildReport(context, metric);
    assert.deepEqual(
      report.compSummary.map((row) => row.label),
      ["Company", "Zone 1", "Zone 2", "Brand Health (7 Stores)"],
    );
    const brandHealth = report.compSummary.at(-1);
    assert.equal(brandHealth?.days[0]?.sales, 700);
    assert.equal(brandHealth?.days[0]?.vsLY, 25);
    assert.equal(brandHealth?.ytd.sales, 700);
    assert.equal(brandHealth?.ytd.vsLY, 25);
  }
});
