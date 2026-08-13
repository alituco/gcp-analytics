import assert from "node:assert/strict";
import test from "node:test";

import type {
  DailyFlashReportData,
  DaySales,
  StoreFlashRow,
  SummaryFlashRow,
} from "../../models/report.types";
import { generateDailyFlashPdf } from "./dailyFlash.template";

const metric: DaySales = { sales: 100, vsLY: 2.5 };

function summary(label: string): SummaryFlashRow {
  return {
    label,
    days: Array.from({ length: 7 }, () => metric),
    wtd: metric,
    ptd: metric,
    qtd: metric,
    ytd: metric,
  };
}

function store(storeIdNum: number, label: string): StoreFlashRow {
  return {
    storeId: `#${storeIdNum}`,
    storeIdNum,
    comp: true,
    storeName: `Store ${storeIdNum}`,
    franchiseeName: label,
    label,
    days: Array.from({ length: 7 }, () => metric),
    wtd: metric,
    ptd: metric,
    qtd: metric,
    ytd: metric,
  };
}

function reportData(): DailyFlashReportData {
  const stores = [store(6, "Corporate")];
  for (let index = 0; index < 22; index += 1) {
    stores.push(store(100 + index, "Zone 1"));
  }
  for (let index = 0; index < 20; index += 1) {
    stores.push(store(200 + index, "Zone 2"));
  }

  return {
    weekLabel: "Week of 8/3/2026",
    asOf: "2026-08-09",
    dayHeaders: [
      "Mon 8/3",
      "Tue 8/4",
      "Wed 8/5",
      "Thu 8/6",
      "Fri 8/7",
      "Sat 8/8",
      "Sun 8/9",
    ],
    dayDates: [
      "8/3/2026",
      "8/4/2026",
      "8/5/2026",
      "8/6/2026",
      "8/7/2026",
      "8/8/2026",
      "8/9/2026",
    ],
    summary: [summary("System Sales"), summary("Comp Sales")],
    compSummary: [summary("Company"), summary("Zone 1"), summary("Zone 2")],
    stores,
    corporateStoreId: 6,
  };
}

test("shared renderer supports Dunn report groups without changing its default layout", async () => {
  const defaultPdf = await generateDailyFlashPdf(reportData());
  const pdf = await generateDailyFlashPdf(reportData(), {
    title: "Dunn Brothers Daily Sales Report",
    systemSummaryMode: "full",
    hideEmptyStoreSections: true,
    storeGroupMode: "label",
    singlePage: true,
    hierarchyMode: "dunn-reference",
  });
  const raw = pdf.toString("latin1");

  assert.equal(
    (defaultPdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length,
    2,
  );
  assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
  assert.equal((raw.match(/\/Type \/Page\b/g) ?? []).length, 1);
});
