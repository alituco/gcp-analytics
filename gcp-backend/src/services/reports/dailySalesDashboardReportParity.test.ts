import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import { withSharedSales } from "../sales/dashboardSources";
import type { DunnDailyReportStore } from "../../repositories/dunnDailyReport.repo";
import {
  getDunnDailyTrend,
  getDunnKpis,
  getDunnLeaderboard,
  getDunnTimeHorizons,
} from "../dunn/dunnDailySales.service";
import {
  getRustyDailyTrend,
  getRustyKpis,
  getRustyLeaderboard,
  getRustyTimeHorizons,
} from "../rusty/rusty.service";
import { dunnDailyFlashTestUtils } from "./dunnDailyFlash.service";
import {
  buildRustyPlumHybridDailyFlashData,
  buildRustyPlumHybridDailyTrafficFlashData,
} from "./rustyPlumDailyFlashHybrid.service";

const AS_OF = "2026-08-16"; // Sunday: dashboard 1W equals report WTD.
const CURRENT_WEEK = [
  "2026-08-10",
  "2026-08-11",
  "2026-08-12",
  "2026-08-13",
  "2026-08-14",
  "2026-08-15",
  "2026-08-16",
];
const PRIOR_WEEK = [
  "2025-08-11",
  "2025-08-12",
  "2025-08-13",
  "2025-08-14",
  "2025-08-15",
  "2025-08-16",
  "2025-08-17",
];
const FISCAL = {
  ptd: { startDate: "2026-08-10", endDate: AS_OF },
  lyPtd: { startDate: "2025-08-11", endDate: "2025-08-17" },
  qtd: { startDate: "2026-07-13", endDate: AS_OF },
  lyQtd: { startDate: "2025-07-14", endDate: "2025-08-17" },
  ytd: { startDate: "2026-01-05", endDate: AS_OF },
  lyYtd: { startDate: "2025-01-06", endDate: "2025-08-17" },
};

type FixtureMetricRow = {
  storeId: number;
  businessDate: string;
  netSalesCents: number;
  traffic: number;
};

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundDisplayedPercent(
  value: number | null | undefined,
): number | null {
  if (value == null) return null;
  return Math.round(Number(value) * 10) / 10;
}

function dashboardPercent(current: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((current - prior) / Math.abs(prior)) * 1000) / 10;
}

function scopedRows(
  rows: FixtureMetricRow[],
  startDate: string,
  endDate: string,
  storeIds: number[] | null | undefined,
): FixtureMetricRow[] {
  const scope = storeIds ? new Set(storeIds) : null;
  return rows.filter(
    (row) =>
      row.businessDate >= startDate &&
      row.businessDate <= endDate &&
      (!scope || scope.has(row.storeId)),
  );
}

function sumRows(rows: FixtureMetricRow[]): {
  netSalesCents: number;
  traffic: number;
} {
  return rows.reduce(
    (totals, row) => ({
      netSalesCents: totals.netSalesCents + row.netSalesCents,
      traffic: totals.traffic + row.traffic,
    }),
    { netSalesCents: 0, traffic: 0 },
  );
}

function fiscalQueryResult(sql: string) {
  if (/AND \$2::date BETWEEN start_date AND end_date/.test(sql)) {
    return {
      rows: [
        {
          fiscal_year: 2026,
          period_number: 9,
          quarter_number: 3,
          start_date: FISCAL.ptd.startDate,
          end_date: "2026-09-06",
        },
      ],
      rowCount: 1,
    };
  }
  if (/AND fiscal_year = \$2/.test(sql)) {
    return {
      rows: [
        {
          fiscal_year: 2026,
          period_number: 1,
          quarter_number: 1,
          start_date: FISCAL.ytd.startDate,
          end_date: "2026-02-01",
        },
        {
          fiscal_year: 2026,
          period_number: 7,
          quarter_number: 3,
          start_date: FISCAL.qtd.startDate,
          end_date: "2026-08-09",
        },
        {
          fiscal_year: 2026,
          period_number: 9,
          quarter_number: 3,
          start_date: FISCAL.ptd.startDate,
          end_date: "2026-09-06",
        },
      ],
      rowCount: 3,
    };
  }
  return null;
}

function reportStore(
  storeIdNum: number,
  displayName: string,
  comp: boolean,
  reportGroup: DunnDailyReportStore["reportGroup"],
): DunnDailyReportStore {
  return {
    storeId: storeIdNum,
    storeIdNum,
    storeKey: String(storeIdNum),
    displayName,
    isActive: true,
    comp,
    reportGroup,
    displayOrder: storeIdNum,
    lastBusinessDate: AS_OF,
  };
}

function valueMap(
  rows: FixtureMetricRow[],
  metric: "sales" | "traffic",
): Map<number, Map<string, number>> {
  const result = new Map<number, Map<string, number>>();
  for (const row of rows) {
    const byDate = result.get(row.storeId) ?? new Map<string, number>();
    byDate.set(
      row.businessDate,
      metric === "sales" ? row.netSalesCents / 100 : row.traffic,
    );
    result.set(row.storeId, byDate);
  }
  return result;
}

function dunnFixtureRows(): FixtureMetricRow[] {
  const rows: FixtureMetricRow[] = [];
  CURRENT_WEEK.forEach((businessDate, index) => {
    rows.push(
      {
        storeId: 6,
        businessDate,
        netSalesCents: 10_000 + index * 101,
        traffic: 10 + index,
      },
      {
        storeId: 7,
        businessDate,
        netSalesCents: 20_000 + index * 203,
        traffic: 20 + index,
      },
      {
        storeId: 20,
        businessDate,
        netSalesCents: 50_000 + index * 307,
        traffic: 25 + index,
      },
      {
        storeId: 29,
        businessDate,
        netSalesCents: 5_000 + index * 109,
        traffic: 5 + index,
      },
      {
        // Historical system store: intentionally absent from report detail.
        storeId: 232,
        businessDate,
        netSalesCents: 7_000 + index * 127,
        traffic: 7 + index,
      },
    );
  });
  PRIOR_WEEK.forEach((businessDate, index) => {
    rows.push(
      {
        storeId: 6,
        businessDate,
        netSalesCents: 8_000 + index * 101,
        traffic: 8 + index,
      },
      {
        storeId: 7,
        businessDate,
        netSalesCents: 16_000 + index * 203,
        traffic: 16 + index,
      },
      {
        storeId: 20,
        businessDate,
        netSalesCents: 40_000 + index * 307,
        traffic: 20 + index,
      },
      {
        storeId: 232,
        businessDate,
        netSalesCents: 6_000 + index * 127,
        traffic: 6 + index,
      },
    );
  });
  rows.push(
    {
      storeId: 6,
      businessDate: "2026-07-13",
      netSalesCents: 12_345,
      traffic: 13,
    },
    {
      storeId: 7,
      businessDate: "2026-01-05",
      netSalesCents: 23_456,
      traffic: 24,
    },
    {
      storeId: 20,
      businessDate: "2026-01-05",
      netSalesCents: 34_567,
      traffic: 35,
    },
    {
      storeId: 232,
      businessDate: "2026-07-13",
      netSalesCents: 7_654,
      traffic: 8,
    },
    {
      storeId: 232,
      businessDate: "2026-01-05",
      netSalesCents: 8_765,
      traffic: 9,
    },
    {
      storeId: 6,
      businessDate: "2025-07-14",
      netSalesCents: 10_000,
      traffic: 10,
    },
    {
      storeId: 7,
      businessDate: "2025-01-06",
      netSalesCents: 20_000,
      traffic: 20,
    },
    {
      storeId: 20,
      businessDate: "2025-01-06",
      netSalesCents: 30_000,
      traffic: 30,
    },
    {
      storeId: 232,
      businessDate: "2025-07-14",
      netSalesCents: 6_543,
      traffic: 7,
    },
    {
      storeId: 232,
      businessDate: "2025-01-06",
      netSalesCents: 7_654,
      traffic: 8,
    },
  );
  return rows;
}

test("Dunn Daily Sales reconciles full totals and compares matched store-days", async (t: TestContext) => {
  const stores = [
    reportStore(6, "Freight House", true, "corporate"),
    reportStore(7, "Hopkins", true, "zone_1"),
    reportStore(20, "Apple Valley", false, "zone_2"),
    // A new comp store with no LY rows protects zero-baseline behavior.
    reportStore(29, "Andover", true, "zone_2"),
  ];
  const historicalStore = {
    ...reportStore(232, "Lakeville", true, "zone_2"),
    isActive: false,
  };
  const systemStores = [...stores, historicalStore];
  const storeIds = stores.map((store) => store.storeIdNum);
  const systemStoreIds = systemStores.map((store) => store.storeIdNum);
  const compIds = new Set(
    systemStores.filter((store) => store.comp).map((store) => store.storeIdNum),
  );
  const fixtureRows = dunnFixtureRows();

  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      const fiscal = fiscalQueryResult(sql);
      if (fiscal) return fiscal;

      if (!sql.includes("FROM public.dunn_daily_store_sales d")) {
        assert.fail(`Unexpected Dunn parity query: ${sql}`);
      }

      const startDate = String(values?.[1] ?? "");
      const endDate = String(values?.[2] ?? "");
      const requestedStoreIds = (values?.[3] as number[] | null) ?? null;
      const rows = scopedRows(
        fixtureRows,
        startDate,
        endDate,
        requestedStoreIds,
      );

      if (sql.includes("d.business_date::text AS business_date")) {
        return {
          rows: rows.map((row) => ({
            store_key: String(row.storeId),
            business_date: row.businessDate,
            net_sales_cents: String(row.netSalesCents),
            trans_count: row.traffic,
          })),
          rowCount: rows.length,
        };
      }

      if (sql.includes("GROUP BY d.business_date")) {
        const byDate = new Map<string, FixtureMetricRow[]>();
        for (const row of rows) {
          const bucket = byDate.get(row.businessDate) ?? [];
          bucket.push(row);
          byDate.set(row.businessDate, bucket);
        }
        return {
          rows: [...byDate.entries()].map(([businessDate, dailyRows]) => {
            const totals = sumRows(dailyRows);
            return {
              busi_date: businessDate,
              net_sales_cents: totals.netSalesCents,
              check_count: totals.traffic,
            };
          }),
          rowCount: byDate.size,
        };
      }

      if (sql.includes("GROUP BY 1, 2, 3, s.store_key")) {
        const byStore = new Map<number, FixtureMetricRow[]>();
        for (const row of rows) {
          const bucket = byStore.get(row.storeId) ?? [];
          bucket.push(row);
          byStore.set(row.storeId, bucket);
        }
        const result = [...byStore.entries()].map(([storeId, storeRows]) => {
          const totals = sumRows(storeRows);
          return {
            store_id: String(storeId),
            store_id_num: storeId,
            store_name:
              systemStores.find((store) => store.storeIdNum === storeId)
                ?.displayName ?? `Store ${storeId}`,
            net_sales_cents: totals.netSalesCents,
            check_count: totals.traffic,
            gross_sales_cents: totals.netSalesCents,
            taxes_cents: 0,
          };
        });
        return { rows: result, rowCount: result.length };
      }

      const totals = sumRows(rows);
      const compTotals = sumRows(
        rows.filter((row) => compIds.has(row.storeId)),
      );
      return {
        rows: [
          {
            net_sales_cents: totals.netSalesCents,
            check_count: totals.traffic,
            comp_net_sales_cents: compTotals.netSalesCents,
            comp_check_count: compTotals.traffic,
            gross_sales_cents: totals.netSalesCents,
            taxes_cents: 0,
          },
        ],
        rowCount: 1,
      };
    },
  );

  const context = {
    asOf: AS_OF,
    monday: CURRENT_WEEK[0],
    dates: CURRENT_WEEK,
    stores,
    systemStores,
    sales: valueMap(fixtureRows, "sales"),
    traffic: valueMap(fixtureRows, "traffic"),
    fiscal: FISCAL,
  };
  const salesReport = dunnDailyFlashTestUtils.buildReport(context, "net_sales");
  const trafficReport = dunnDailyFlashTestUtils.buildReport(context, "traffic");
  const [kpis, trend, horizons, leaderboard] = await Promise.all([
    getDunnKpis(AS_OF, "1D", storeIds, systemStoreIds),
    getDunnDailyTrend(AS_OF, "1W", systemStoreIds),
    getDunnTimeHorizons(AS_OF, systemStoreIds),
    getDunnLeaderboard(AS_OF, "1W", storeIds),
  ]);

  const systemSales = salesReport.summary.find(
    (row) => row.label === "System Sales",
  );
  const systemTraffic = trafficReport.summary.find(
    (row) => row.label === "System Traffic",
  );
  const compSales = salesReport.summary.find(
    (row) => row.label === "Comp Sales",
  );
  assert.ok(systemSales);
  assert.ok(systemTraffic);
  assert.ok(compSales);

  const asOfIndex = CURRENT_WEEK.indexOf(AS_OF);
  const priorDate = PRIOR_WEEK[asOfIndex];
  const currentSystem = sumRows(
    scopedRows(fixtureRows, AS_OF, AS_OF, systemStoreIds),
  );
  const priorSystem = sumRows(
    scopedRows(fixtureRows, priorDate, priorDate, systemStoreIds),
  );
  const currentComp = sumRows(
    scopedRows(fixtureRows, AS_OF, AS_OF, storeIds).filter((row) =>
      compIds.has(row.storeId),
    ),
  );
  const priorComp = sumRows(
    scopedRows(fixtureRows, priorDate, priorDate, storeIds).filter((row) =>
      compIds.has(row.storeId),
    ),
  );
  const currentAverage =
    currentSystem.netSalesCents / 100 / currentSystem.traffic;
  const priorAverage = priorSystem.netSalesCents / 100 / priorSystem.traffic;

  assert.equal(
    systemSales.days[asOfIndex]?.sales,
    currentSystem.netSalesCents / 100,
  );
  assert.equal(systemTraffic.days[asOfIndex]?.sales, currentSystem.traffic);
  assert.equal(
    compSales.days[asOfIndex]?.sales,
    currentComp.netSalesCents / 100,
  );

  const kpiByLabel = new Map(kpis.map((kpi) => [kpi.label, kpi]));
  assert.deepEqual(kpiByLabel.get("Total System Sales"), {
    label: "Total System Sales",
    value: systemSales.days[asOfIndex]?.sales,
    previousValue: priorSystem.netSalesCents / 100,
    changePercent: roundDisplayedPercent(systemSales.days[asOfIndex]?.vsLY),
    format: "currency",
  });
  assert.deepEqual(kpiByLabel.get("Total Checks"), {
    label: "Total Checks",
    value: systemTraffic.days[asOfIndex]?.sales,
    previousValue: priorSystem.traffic,
    changePercent: roundDisplayedPercent(systemTraffic.days[asOfIndex]?.vsLY),
    format: "number",
  });
  assert.deepEqual(kpiByLabel.get("Average Check"), {
    label: "Average Check",
    value: round2(currentAverage),
    previousValue: round2(priorAverage),
    changePercent: dashboardPercent(currentAverage, priorAverage),
    format: "currency",
  });
  assert.deepEqual(kpiByLabel.get("Comp Sales"), {
    label: "Comp Sales",
    value: compSales.days[asOfIndex]?.sales,
    previousValue: priorComp.netSalesCents / 100,
    changePercent: roundDisplayedPercent(compSales.days[asOfIndex]?.vsLY),
    format: "currency",
  });
  assert.deepEqual(
    trend,
    CURRENT_WEEK.map((date, index) => ({
      date,
      sales: systemSales.days[index]?.sales ?? 0,
      traffic: systemTraffic.days[index]?.sales ?? 0,
    })),
  );

  // #29 has current sales but no LY history. It contributes to sales and
  // traffic above, while the comparison matches the report for paired stores.
  const pairedStores = systemStores.filter((s) => s.storeIdNum !== 29);
  const pairedSales = dunnDailyFlashTestUtils
    .buildReport({ ...context, systemStores: pairedStores }, "net_sales")
    .summary.find((row) => row.label === "System Sales");
  assert.ok(pairedSales);
  const pairedHorizons = await getDunnTimeHorizons(
    AS_OF,
    pairedStores.map((s) => s.storeIdNum),
  );
  for (const horizon of horizons) {
    const horizonKey = horizon.horizon.toLowerCase() as "ptd" | "qtd" | "ytd";
    const reportSales: { sales: number; vsLY: number | null } =
      systemSales[horizonKey];
    const reportTraffic: { sales: number; vsLY: number | null } =
      systemTraffic[horizonKey];
    assert.equal(horizon.sales, reportSales.sales);
    assert.equal(horizon.trafficCount, reportTraffic.sales);
    const expected = roundDisplayedPercent(pairedSales[horizonKey].vsLY);
    assert.equal(horizon.varianceToLY, expected);
    assert.notEqual(
      horizon.varianceToLY,
      roundDisplayedPercent(reportSales.vsLY),
    );
    const paired = pairedHorizons.find((r) => r.horizon === horizon.horizon);
    assert.equal(paired?.sales, pairedSales[horizonKey].sales);
    assert.equal(paired?.varianceToLY, expected);
  }

  const performanceByStore = new Map(
    [...leaderboard.topPerformers, ...leaderboard.bottomPerformers].map(
      (row) => [Number(row.storeId), row],
    ),
  );
  for (const reportRow of salesReport.stores) {
    const pageRow = performanceByStore.get(reportRow.storeIdNum);
    assert.ok(
      pageRow,
      `missing Dunn Store Performance row #${reportRow.storeIdNum}`,
    );
    assert.equal(pageRow.sales, reportRow.wtd.sales);
    assert.equal(
      pageRow.compSalesPercent,
      roundDisplayedPercent(reportRow.wtd.vsLY),
    );
  }
});

type RustyFixtureRow = FixtureMetricRow & {
  storeKey: string;
  source: "plum_pos" | "toast_pos";
  canonicalTraffic: number;
  servingTraffic: number | null;
  netSalesOverridden?: boolean;
  noData?: boolean;
};

function rustyFixtureRows(): RustyFixtureRow[] {
  const rows: RustyFixtureRow[] = [];
  CURRENT_WEEK.forEach((businessDate, index) => {
    rows.push(
      {
        storeId: 536,
        storeKey: "536",
        businessDate,
        netSalesCents: 12_000 + index * 101,
        traffic: 12 + index,
        canonicalTraffic: 12 + index,
        servingTraffic: 12 + index,
        source: "plum_pos",
      },
      {
        storeId: 3848,
        storeKey: "3848",
        businessDate,
        netSalesCents: 22_000 + index * 211,
        traffic: 22 + index,
        // The as-of row exercises the verified serving traffic fallback.
        canonicalTraffic: businessDate === AS_OF ? 0 : 22 + index,
        servingTraffic: 22 + index,
        netSalesOverridden: businessDate === AS_OF,
        source: "plum_pos",
      },
      {
        storeId: 3959,
        storeKey: "3959",
        businessDate,
        netSalesCents: 32_000 + index * 307,
        traffic: 32 + index,
        canonicalTraffic: 32 + index,
        servingTraffic: null,
        source: "toast_pos",
      },
      {
        storeId: 3999,
        storeKey: "3999",
        businessDate,
        netSalesCents: 8_000 + index * 71,
        traffic: 8 + index,
        canonicalTraffic: 8 + index,
        servingTraffic: 8 + index,
        source: "plum_pos",
      },
    );
  });
  PRIOR_WEEK.forEach((businessDate, index) => {
    rows.push(
      {
        storeId: 536,
        storeKey: "536",
        businessDate,
        netSalesCents: 10_000 + index * 101,
        traffic: 10 + index,
        canonicalTraffic: 10 + index,
        servingTraffic: 10 + index,
        source: "plum_pos",
      },
      {
        storeId: 3848,
        storeKey: "3848",
        businessDate,
        netSalesCents: 18_000 + index * 211,
        traffic: 18 + index,
        canonicalTraffic: 18 + index,
        servingTraffic: 18 + index,
        source: "plum_pos",
      },
      // Checklist comp store 3998 has LY data but no current data. It must
      // remain in both report and dashboard comp comparison populations.
      {
        storeId: 3998,
        storeKey: "3998",
        businessDate,
        netSalesCents: 9_000 + index * 83,
        traffic: 9 + index,
        canonicalTraffic: 9 + index,
        servingTraffic: 9 + index,
        source: "plum_pos",
      },
      // Historical store 3999 is outside today's checklist but remains in the
      // emailed report's System LY population.
      {
        storeId: 3999,
        storeKey: "3999",
        businessDate,
        netSalesCents: 7_000 + index * 71,
        traffic: 7 + index,
        canonicalTraffic: 7 + index,
        servingTraffic: 7 + index,
        source: "plum_pos",
      },
    );
  });
  rows.push(
    {
      storeId: 536,
      storeKey: "536",
      businessDate: "2026-07-13",
      netSalesCents: 13_579,
      traffic: 14,
      canonicalTraffic: 14,
      servingTraffic: 14,
      source: "plum_pos",
    },
    {
      storeId: 3848,
      storeKey: "3848",
      businessDate: "2026-01-05",
      netSalesCents: 24_680,
      traffic: 25,
      canonicalTraffic: 25,
      servingTraffic: 25,
      source: "plum_pos",
    },
    {
      storeId: 536,
      storeKey: "536",
      businessDate: "2025-07-14",
      netSalesCents: 11_111,
      traffic: 11,
      canonicalTraffic: 11,
      servingTraffic: 11,
      source: "plum_pos",
    },
    {
      storeId: 3848,
      storeKey: "3848",
      businessDate: "2025-01-06",
      netSalesCents: 20_000,
      traffic: 20,
      canonicalTraffic: 20,
      servingTraffic: 20,
      source: "plum_pos",
    },
  );
  return rows;
}

test("Rusty Daily Sales reconciles full totals and compares matched store-days", async (t: TestContext) => {
  const priorMomosEmail = process.env.MOMOS_EMAIL;
  const priorMomosPassword = process.env.MOMOS_PASSWORD;
  delete process.env.MOMOS_EMAIL;
  delete process.env.MOMOS_PASSWORD;
  t.after(() => {
    if (priorMomosEmail === undefined) delete process.env.MOMOS_EMAIL;
    else process.env.MOMOS_EMAIL = priorMomosEmail;
    if (priorMomosPassword === undefined) delete process.env.MOMOS_PASSWORD;
    else process.env.MOMOS_PASSWORD = priorMomosPassword;
  });

  const storeMeta = [
    {
      store_key: "536",
      display_name: "Corporate",
      owner_franchisee_id: 1,
      franchisee_name: "Corporate",
      comp: true,
    },
    {
      store_key: "3848",
      display_name: "Beaumont, TX",
      owner_franchisee_id: 2,
      franchisee_name: "Beaumont",
      comp: true,
    },
    {
      store_key: "3959",
      display_name: "Dulles IAD",
      owner_franchisee_id: 3,
      franchisee_name: "Dulles",
      comp: false,
    },
    {
      store_key: "3998",
      display_name: "Checklist Prior-year Comp Store",
      owner_franchisee_id: 4,
      franchisee_name: "Checklist Prior Store",
      comp: true,
    },
    {
      store_key: "3999",
      display_name: "Historical System Store",
      owner_franchisee_id: 5,
      franchisee_name: "Historical Store",
      comp: true,
    },
  ];
  const storeIds = [536, 3848, 3959, 3998];
  const systemStoreIds = storeMeta.map((store) => Number(store.store_key));
  const compStoreIds = new Set([536, 3848, 3998]);
  const fixtureRows = rustyFixtureRows();

  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      const fiscal = fiscalQueryResult(sql);
      if (fiscal) return fiscal;

      if (/FROM stores s LEFT JOIN franchisees f/.test(sql)) {
        return { rows: storeMeta, rowCount: storeMeta.length };
      }

      if (/FROM public\.pos_daily_store_sales_canonical p/.test(sql)) {
        const startDate = String(values?.[1] ?? "");
        const endDate = String(values?.[2] ?? "");
        const requested = Array.isArray(values?.[3])
          ? (values?.[3] as string[]).map(Number)
          : null;
        const rows = fixtureRows.filter(
          (row) =>
            row.businessDate >= startDate &&
            row.businessDate <= endDate &&
            (!requested || requested.includes(row.storeId)),
        );
        return {
          rows: rows.map((row) => ({
            store_id: row.storeId,
            store_key: row.storeKey,
            business_date: row.businessDate,
            net_sales: (row.netSalesCents / 100).toFixed(2),
            gross_sales: (row.netSalesCents / 100).toFixed(2),
            tax: "0.00",
            canonical_trans_count: row.canonicalTraffic,
            override_trans_count: null,
            net_sales_overridden: row.netSalesOverridden ?? false,
            serving_check_count: row.servingTraffic,
            no_data: row.noData ?? false,
            source: row.source,
            scraped_at: new Date("2026-08-17T12:00:00Z"),
          })),
          rowCount: rows.length,
        };
      }

      if (/FROM public\.pos_daily_store_sales_canonical d/.test(sql)) {
        return { rows: [], rowCount: 0 };
      }

      assert.fail(`Unexpected Rusty parity query: ${sql}`);
    },
  );

  const [salesReport, trafficReport] = await Promise.all([
    buildRustyPlumHybridDailyFlashData(AS_OF, storeIds),
    buildRustyPlumHybridDailyTrafficFlashData(AS_OF, storeIds),
  ]);
  const [kpis, trend, horizons, leaderboard] = await Promise.all([
    getRustyKpis(AS_OF, "1D", storeIds, systemStoreIds, false),
    getRustyDailyTrend(AS_OF, "1W", systemStoreIds),
    getRustyTimeHorizons(AS_OF, storeIds, systemStoreIds),
    getRustyLeaderboard(AS_OF, "1W", storeIds),
  ]);

  const totalSales = salesReport.summary.find((row) => row.label === "Total");
  const totalTraffic = trafficReport.summary.find(
    (row) => row.label === "Total",
  );
  const compSales = salesReport.compSummary.find(
    (row) => row.label === "Total",
  );
  const compTraffic = trafficReport.compSummary.find(
    (row) => row.label === "Total",
  );
  assert.ok(totalSales);
  assert.ok(totalTraffic);
  assert.ok(compSales);
  assert.ok(compTraffic);

  const asOfIndex = CURRENT_WEEK.indexOf(AS_OF);
  const priorDate = PRIOR_WEEK[asOfIndex];
  const currentRows = scopedRows(fixtureRows, AS_OF, AS_OF, storeIds);
  const priorRows = scopedRows(fixtureRows, priorDate, priorDate, storeIds);
  const systemPriorRows = scopedRows(
    fixtureRows,
    priorDate,
    priorDate,
    systemStoreIds,
  );
  const currentTotals = sumRows(
    scopedRows(fixtureRows, AS_OF, AS_OF, systemStoreIds),
  );
  const systemPriorTotals = sumRows(systemPriorRows);
  const currentComp = sumRows(
    currentRows.filter((row) => compStoreIds.has(row.storeId)),
  );
  const priorComp = sumRows(
    priorRows.filter((row) => compStoreIds.has(row.storeId)),
  );
  const currentAverage =
    currentTotals.netSalesCents / 100 / currentTotals.traffic;
  const priorAverage =
    systemPriorTotals.netSalesCents / 100 / systemPriorTotals.traffic;
  const kpiByLabel = new Map(kpis.map((kpi) => [kpi.label, kpi]));

  assert.deepEqual(kpiByLabel.get("Total System Sales"), {
    label: "Total System Sales",
    value: currentTotals.netSalesCents / 100,
    previousValue: systemPriorTotals.netSalesCents / 100,
    changePercent: roundDisplayedPercent(totalSales.days[asOfIndex]?.vsLY),
    format: "currency",
  });
  assert.deepEqual(kpiByLabel.get("Total Checks (Comp)"), {
    label: "Total Checks (Comp)",
    value: currentComp.traffic,
    previousValue: priorComp.traffic,
    changePercent: roundDisplayedPercent(compTraffic.days[asOfIndex]?.vsLY),
    format: "number",
  });
  assert.deepEqual(kpiByLabel.get("Average Check"), {
    label: "Average Check",
    value: round2(currentAverage),
    previousValue: round2(priorAverage),
    changePercent: dashboardPercent(currentAverage, priorAverage),
    format: "currency",
  });
  assert.deepEqual(kpiByLabel.get("Comp Sales"), {
    label: "Comp Sales",
    value: currentComp.netSalesCents / 100,
    previousValue: priorComp.netSalesCents / 100,
    changePercent: roundDisplayedPercent(compSales.days[asOfIndex]?.vsLY),
    format: "currency",
  });

  assert.deepEqual(
    trend,
    CURRENT_WEEK.map((date, index) => ({
      date,
      sales: totalSales.days[index]?.sales ?? 0,
      traffic: totalTraffic.days[index]?.sales ?? 0,
    })),
  );

  // #3959 has current days only and #3998 has LY days only. Neither
  // contributes to the percentage. The historical system store #3999 does.
  const pairedIds = [536, 3848, 3999];
  const pairedSales = (
    await buildRustyPlumHybridDailyFlashData(AS_OF, pairedIds, pairedIds)
  ).summary.find((row) => row.label === "Total");
  assert.ok(pairedSales);
  const pairedHorizons = await getRustyTimeHorizons(AS_OF, pairedIds);
  for (const horizon of horizons) {
    const key = horizon.horizon.toLowerCase() as "ptd" | "qtd" | "ytd";
    assert.equal(horizon.sales, totalSales[key].sales);
    assert.equal(horizon.trafficCount, totalTraffic[key].sales);
    const expected = roundDisplayedPercent(pairedSales[key].vsLY);
    assert.equal(horizon.varianceToLY, expected);
    assert.notEqual(
      horizon.varianceToLY,
      roundDisplayedPercent(totalSales[key].vsLY),
    );
    const paired = pairedHorizons.find((r) => r.horizon === horizon.horizon);
    assert.equal(paired?.sales, pairedSales[key].sales);
    assert.equal(paired?.varianceToLY, expected);
  }

  const performanceByStore = new Map(
    [...leaderboard.topPerformers, ...leaderboard.bottomPerformers].map(
      (row) => [Number(row.storeId), row],
    ),
  );
  for (const reportRow of salesReport.stores.filter((row) => {
    const meta = storeMeta.find(
      (store) => Number(store.store_key) === row.storeIdNum,
    );
    return row.storeIdNum !== 536 && meta?.comp && row.wtd.sales > 0;
  })) {
    const pageRow = performanceByStore.get(reportRow.storeIdNum);
    assert.ok(
      pageRow,
      `missing Rusty Store Performance row #${reportRow.storeIdNum}`,
    );
    assert.equal(pageRow.sales, reportRow.wtd.sales);
    assert.equal(
      pageRow.compSalesPercent,
      roundDisplayedPercent(reportRow.wtd.vsLY),
    );
  }
});

for (const brand of ["dunn_brothers", "rusty_taco"] as const) {
  test(`${brand} shared horizons pair exact dates and keep unmatched current sales`, async (t) => {
    const calls: unknown[][] = [];
    t.mock.method(
      pool,
      "query",
      async (query: string | QueryConfig, values: unknown[]) => {
        const sql = queryText(query);
        const fiscal = fiscalQueryResult(sql);
        if (fiscal) return fiscal;
        assert.match(sql, /FROM sales_history\.sales_daily/);
        calls.push(values);
        const day = (business_date: string, dollars: number) => ({
          store_key: "6",
          business_date,
          trans_count: dollars ? 3 : 0,
          ...(brand === "rusty_taco"
            ? { net_sales: dollars.toFixed(2), no_data: false }
            : { net_sales_cents: String(dollars * 100) }),
        });
        const rows =
          values[1] === "2025-12-30"
            ? [
                day(CURRENT_WEEK[0], 125),
                day(CURRENT_WEEK[1], 20),
                day(CURRENT_WEEK[2], 25),
              ]
            : [
                day(PRIOR_WEEK[0], 100),
                day(PRIOR_WEEK[1], 0),
                day(PRIOR_WEEK[3], 75),
              ];
        return { rows, rowCount: rows.length };
      },
    );
    const read = (scope: number[]) =>
      withSharedSales(brand, "daily", () =>
        brand === "rusty_taco"
          ? getRustyTimeHorizons(AS_OF, [7], scope)
          : getDunnTimeHorizons(AS_OF, scope),
      );
    const horizons = await read([6]);
    assert.equal(horizons.length, 3);
    for (const row of horizons) {
      assert.equal(row.sales, 170);
      assert.equal(row.trafficCount, 9);
      // LY day three is a one-day gap. The current run from day four
      // extends at least a week beyond the last observed report.
      assert.equal(row.varianceToLY, 70);
      assert.equal(row.coverage.matchedDays, 3);
      if (row.horizon === "PTD") assert.equal(row.coverage.eligibleDays, 3);
    }
    for (const row of await read([])) {
      assert.equal(row.sales, 0);
      assert.equal(row.varianceToLY, null);
      assert.equal(row.coverage.storeCount, 0);
    }
    const ids = brand === "rusty_taco" ? ["6"] : [6];
    assert.deepEqual(calls, [
      [brand, "2025-12-30", "2026-08-22", ids],
      [brand, "2024-12-31", "2025-08-23", ids],
    ]);
  });
}
