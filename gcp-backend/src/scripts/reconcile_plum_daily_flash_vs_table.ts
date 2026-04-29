import "dotenv/config";

import { promises as fs } from "node:fs";
import path from "node:path";
import { getDailyFlashFiscalBounds } from "../repositories/fiscalPeriods.repo";
import { getPlumDailySalesForDates } from "../repositories/plumIngestion.repo";
import { getBrandStoreMetadata } from "../repositories/stores.repo";
import { buildRustyPlumHybridDailyFlashData } from "../services/reports/rustyPlumDailyFlashHybrid.service";

const BRAND_KEY = "rusty_taco";
const CORPORATE_STORE_ID = 536;

type DaySalesLike = {
  sales: number;
  vsLY: number | null;
};

type Scope = "system_total" | "comp_total";

type ScopeComparisonRow = {
  asOf: string;
  scope: Scope;
  reportPtdSales: number;
  tablePtdSales: number;
  ptdSalesDiff: number;
  reportPtdVsLy: number | null;
  tablePtdVsLy: number | null;
  ptdVsLyDiff: number | null;
  reportQtdSales: number;
  tableQtdSales: number;
  qtdSalesDiff: number;
  reportQtdVsLy: number | null;
  tableQtdVsLy: number | null;
  qtdVsLyDiff: number | null;
  reportYtdSales: number;
  tableYtdSales: number;
  ytdSalesDiff: number;
  reportYtdVsLy: number | null;
  tableYtdVsLy: number | null;
  ytdVsLyDiff: number | null;
  hasDiff: boolean;
  notes: string;
};

type ScopeTotals = {
  scope: Scope | "all_scopes";
  rows: number;
  rowsWithDiff: number;
  sumPtdSalesDiff: number;
  sumQtdSalesDiff: number;
  sumYtdSalesDiff: number;
  sumAbsPtdSalesDiff: number;
  sumAbsQtdSalesDiff: number;
  sumAbsYtdSalesDiff: number;
  sumPtdVsLyDiff: number;
  sumQtdVsLyDiff: number;
  sumYtdVsLyDiff: number;
};

type SalesByStoreByDate = Map<number, Map<string, number>>;

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toYmd(d);
}

function weekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const dow = d.getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setUTCDate(d.getUTCDate() + diff);
  return toYmd(d);
}

function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYmd(d);
}

function minYmd(values: string[]): string {
  let out = values[0] ?? "";
  for (const value of values) {
    if (value < out) out = value;
  }
  return out;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000000) / 10000;
}

function normalizeStoreIdNum(raw: string): number | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNetSales(raw: string): number | null {
  const s = String(raw || "")
    .trim()
    .replace(/,/g, "");
  if (!s) return null;
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return round2(n);
}

function hasAnyDataInRange(
  salesByStoreByDate: SalesByStoreByDate,
  storeIdNum: number,
  startDate: string,
  endDate: string,
): boolean {
  const byDate = salesByStoreByDate.get(storeIdNum);
  if (!byDate) return false;
  for (const date of byDate.keys()) {
    if (date >= startDate && date <= endDate) return true;
  }
  return false;
}

function sumRangeForStore(
  salesByStoreByDate: SalesByStoreByDate,
  storeIdNum: number,
  startDate: string,
  endDate: string,
): number {
  const byDate = salesByStoreByDate.get(storeIdNum);
  if (!byDate) return 0;
  let sum = 0;
  for (const [date, sales] of byDate.entries()) {
    if (date < startDate || date > endDate) continue;
    sum += sales;
  }
  return round2(sum);
}

function parseStoreIdsCsv(raw: string): number[] {
  const out = new Set<number>();
  for (const piece of raw.split(",")) {
    const n = Number.parseInt(piece.trim(), 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function parseArgs(): {
  startDate: string;
  endDate: string;
  storeIds: number[] | undefined;
  outputPath: string;
} {
  const startDate = (process.argv[2] ?? "").trim();
  const endDate = (process.argv[3] ?? "").trim();

  if (!isYmd(startDate) || !isYmd(endDate)) {
    throw new Error(
      "Usage: tsx src/scripts/reconcile_plum_daily_flash_vs_table.ts YYYY-MM-DD YYYY-MM-DD [--store-ids=536,3959] [--output=./scratch/file.csv]",
    );
  }
  if (startDate > endDate) {
    throw new Error("startDate cannot be greater than endDate");
  }

  let storeIds: number[] | undefined;
  let outputPath = path.resolve(
    process.cwd(),
    "scratch",
    `plum_daily_flash_reconciliation_${startDate}_${endDate}.csv`,
  );

  for (const arg of process.argv.slice(4)) {
    if (arg.startsWith("--store-ids=")) {
      const parsed = parseStoreIdsCsv(arg.slice("--store-ids=".length));
      storeIds = parsed.length > 0 ? parsed : undefined;
      continue;
    }
    if (arg.startsWith("--output=")) {
      const rawPath = arg.slice("--output=".length).trim();
      if (rawPath) outputPath = path.resolve(process.cwd(), rawPath);
      continue;
    }
    throw new Error(`Unknown arg: ${arg}`);
  }

  return { startDate, endDate, storeIds, outputPath };
}

function salesMapFromRows(
  rows: Array<{
    store_key: string;
    business_date: string;
    net_sales: string;
    no_data: boolean;
  }>,
): SalesByStoreByDate {
  const salesByStoreByDate: SalesByStoreByDate = new Map();
  for (const row of rows) {
    if (row.no_data) continue;
    const sid = normalizeStoreIdNum(row.store_key);
    const net = parseNetSales(row.net_sales);
    if (sid == null || net == null) continue;

    let byDate = salesByStoreByDate.get(sid);
    if (!byDate) {
      byDate = new Map<string, number>();
      salesByStoreByDate.set(sid, byDate);
    }
    byDate.set(row.business_date, net);
  }
  return salesByStoreByDate;
}

function findTotalRow(rows: Array<{ label: string }>): {
  ptd: DaySalesLike;
  qtd: DaySalesLike;
  ytd: DaySalesLike;
} {
  const total = rows.find((row) => row.label === "Total") as
    | {
        ptd: DaySalesLike;
        qtd: DaySalesLike;
        ytd: DaySalesLike;
      }
    | undefined;
  if (!total) {
    throw new Error("Daily Flash data missing Total row");
  }
  return total;
}

function toNullableDiff(a: number | null, b: number | null): number | null {
  if (a == null && b == null) return null;
  if (a == null || b == null) return null;
  return Math.round((a - b) * 10000) / 10000;
}

function isDifferentNumber(a: number, b: number, epsilon = 0.005): boolean {
  return Math.abs(a - b) > epsilon;
}

function isDifferentNullablePct(
  a: number | null,
  b: number | null,
  epsilon = 0.00005,
): boolean {
  if (a == null && b == null) return false;
  if (a == null || b == null) return true;
  return Math.abs(a - b) > epsilon;
}

function aggregatePeriod(
  salesByStoreByDate: SalesByStoreByDate,
  storeIds: number[],
  curStart: string,
  curEnd: string,
  lyStart: string,
  lyEnd: string,
): DaySalesLike {
  let cur = 0;
  let ly = 0;
  for (const sid of storeIds) {
    cur += sumRangeForStore(salesByStoreByDate, sid, curStart, curEnd);
    ly += sumRangeForStore(salesByStoreByDate, sid, lyStart, lyEnd);
  }
  return { sales: round2(cur), vsLY: pctChange(cur, ly) };
}

function csvEscape(value: string | number | boolean | null): string {
  if (value == null) return "";
  const text = String(value);
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(rows: ScopeComparisonRow[], totals: ScopeTotals[]): string {
  const lines: string[] = [];
  lines.push(
    [
      "as_of_date",
      "scope",
      "report_ptd_sales",
      "table_ptd_sales",
      "ptd_sales_diff",
      "report_ptd_vs_ly_pct",
      "table_ptd_vs_ly_pct",
      "ptd_vs_ly_diff",
      "report_qtd_sales",
      "table_qtd_sales",
      "qtd_sales_diff",
      "report_qtd_vs_ly_pct",
      "table_qtd_vs_ly_pct",
      "qtd_vs_ly_diff",
      "report_ytd_sales",
      "table_ytd_sales",
      "ytd_sales_diff",
      "report_ytd_vs_ly_pct",
      "table_ytd_vs_ly_pct",
      "ytd_vs_ly_diff",
      "has_diff",
      "notes",
    ].join(","),
  );

  for (const row of rows) {
    lines.push(
      [
        row.asOf,
        row.scope,
        row.reportPtdSales,
        row.tablePtdSales,
        row.ptdSalesDiff,
        row.reportPtdVsLy,
        row.tablePtdVsLy,
        row.ptdVsLyDiff,
        row.reportQtdSales,
        row.tableQtdSales,
        row.qtdSalesDiff,
        row.reportQtdVsLy,
        row.tableQtdVsLy,
        row.qtdVsLyDiff,
        row.reportYtdSales,
        row.tableYtdSales,
        row.ytdSalesDiff,
        row.reportYtdVsLy,
        row.tableYtdVsLy,
        row.ytdVsLyDiff,
        row.hasDiff,
        row.notes,
      ]
        .map((v) => csvEscape(v as string | number | boolean | null))
        .join(","),
    );
  }

  lines.push("");
  lines.push(
    [
      "section",
      "scope",
      "rows_checked",
      "rows_with_diff",
      "sum_ptd_sales_diff",
      "sum_qtd_sales_diff",
      "sum_ytd_sales_diff",
      "sum_abs_ptd_sales_diff",
      "sum_abs_qtd_sales_diff",
      "sum_abs_ytd_sales_diff",
      "sum_ptd_vs_ly_diff",
      "sum_qtd_vs_ly_diff",
      "sum_ytd_vs_ly_diff",
    ].join(","),
  );
  for (const t of totals) {
    lines.push(
      [
        "totals",
        t.scope,
        t.rows,
        t.rowsWithDiff,
        round2(t.sumPtdSalesDiff),
        round2(t.sumQtdSalesDiff),
        round2(t.sumYtdSalesDiff),
        round2(t.sumAbsPtdSalesDiff),
        round2(t.sumAbsQtdSalesDiff),
        round2(t.sumAbsYtdSalesDiff),
        Math.round(t.sumPtdVsLyDiff * 10000) / 10000,
        Math.round(t.sumQtdVsLyDiff * 10000) / 10000,
        Math.round(t.sumYtdVsLyDiff * 10000) / 10000,
      ].join(","),
    );
  }

  return `${lines.join("\n")}\n`;
}

function buildTotals(rows: ScopeComparisonRow[]): ScopeTotals[] {
  const scopes: Array<Scope | "all_scopes"> = [
    "system_total",
    "comp_total",
    "all_scopes",
  ];

  return scopes.map((scope): ScopeTotals => {
    const scopedRows =
      scope === "all_scopes" ? rows : rows.filter((row) => row.scope === scope);

    return {
      scope,
      rows: scopedRows.length,
      rowsWithDiff: scopedRows.filter((row) => row.hasDiff).length,
      sumPtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + row.ptdSalesDiff,
        0,
      ),
      sumQtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + row.qtdSalesDiff,
        0,
      ),
      sumYtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + row.ytdSalesDiff,
        0,
      ),
      sumAbsPtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + Math.abs(row.ptdSalesDiff),
        0,
      ),
      sumAbsQtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + Math.abs(row.qtdSalesDiff),
        0,
      ),
      sumAbsYtdSalesDiff: scopedRows.reduce(
        (sum, row) => sum + Math.abs(row.ytdSalesDiff),
        0,
      ),
      sumPtdVsLyDiff: scopedRows.reduce(
        (sum, row) => sum + (row.ptdVsLyDiff ?? 0),
        0,
      ),
      sumQtdVsLyDiff: scopedRows.reduce(
        (sum, row) => sum + (row.qtdVsLyDiff ?? 0),
        0,
      ),
      sumYtdVsLyDiff: scopedRows.reduce(
        (sum, row) => sum + (row.ytdVsLyDiff ?? 0),
        0,
      ),
    };
  });
}

async function main() {
  const {
    startDate,
    endDate,
    storeIds: requestedStoreIds,
    outputPath,
  } = parseArgs();

  console.log(
    `[plum:reconcile] start range=${startDate}..${endDate} store_scope=${requestedStoreIds?.join(",") ?? "auto"}`,
  );

  const brandStores = await getBrandStoreMetadata(BRAND_KEY);
  const compByStoreIdNum = new Map<number, boolean>();
  const activeBrandStoreIdNums: number[] = [];
  for (const store of brandStores) {
    const sid = normalizeStoreIdNum(store.store_key);
    if (sid == null) continue;
    compByStoreIdNum.set(sid, store.comp ?? true);
    activeBrandStoreIdNums.push(sid);
  }

  const rows: ScopeComparisonRow[] = [];
  for (let asOf = startDate; asOf <= endDate; asOf = addDays(asOf, 1)) {
    const report = await buildRustyPlumHybridDailyFlashData(
      asOf,
      requestedStoreIds,
    );
    const reportSystemTotal = findTotalRow(report.summary);
    const reportCompTotal = findTotalRow(report.compSummary);

    const bounds = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
    const monday = weekMonday(asOf);
    const lyMonday = shiftWeeks(monday, -52);
    const fetchStart = minYmd([
      bounds.ytd.startDate,
      bounds.lyYtd.startDate,
      monday,
      lyMonday,
    ]);

    const plumRows = await getPlumDailySalesForDates(
      BRAND_KEY,
      fetchStart,
      asOf,
      undefined,
    );
    const salesByStoreByDate = salesMapFromRows(plumRows);

    const scopedStoreIds = new Set<number>();
    if (requestedStoreIds && requestedStoreIds.length > 0) {
      for (const sid of requestedStoreIds) scopedStoreIds.add(sid);
    } else {
      for (const [sid] of salesByStoreByDate.entries()) {
        if (
          hasAnyDataInRange(salesByStoreByDate, sid, bounds.ytd.startDate, asOf)
        ) {
          scopedStoreIds.add(sid);
        }
      }
      if (scopedStoreIds.size === 0) {
        for (const sid of salesByStoreByDate.keys()) scopedStoreIds.add(sid);
      }
      if (scopedStoreIds.size === 0) {
        for (const sid of activeBrandStoreIdNums) scopedStoreIds.add(sid);
      }
    }

    const systemSummaryStoreIds = new Set<number>();
    for (const sid of salesByStoreByDate.keys()) {
      const hasCurrentWindowData = hasAnyDataInRange(
        salesByStoreByDate,
        sid,
        bounds.ytd.startDate,
        asOf,
      );
      const hasLyWindowData = hasAnyDataInRange(
        salesByStoreByDate,
        sid,
        bounds.lyYtd.startDate,
        bounds.lyYtd.endDate,
      );
      if (hasCurrentWindowData || hasLyWindowData) {
        systemSummaryStoreIds.add(sid);
      }
    }
    if (systemSummaryStoreIds.size === 0) {
      for (const sid of scopedStoreIds) systemSummaryStoreIds.add(sid);
    }

    const sortedSystemIds = [...systemSummaryStoreIds].sort((a, b) => a - b);
    const sortedScopedIds = [...scopedStoreIds].sort((a, b) => a - b);
    const compScopedIds = sortedScopedIds.filter(
      (sid) =>
        sid === CORPORATE_STORE_ID || (compByStoreIdNum.get(sid) ?? true),
    );

    const tableSystemPtd = aggregatePeriod(
      salesByStoreByDate,
      sortedSystemIds,
      bounds.ptd.startDate,
      asOf,
      bounds.lyPtd.startDate,
      bounds.lyPtd.endDate,
    );
    const tableSystemQtd = aggregatePeriod(
      salesByStoreByDate,
      sortedSystemIds,
      bounds.qtd.startDate,
      asOf,
      bounds.lyQtd.startDate,
      bounds.lyQtd.endDate,
    );
    const tableSystemYtd = aggregatePeriod(
      salesByStoreByDate,
      sortedSystemIds,
      bounds.ytd.startDate,
      asOf,
      bounds.lyYtd.startDate,
      bounds.lyYtd.endDate,
    );

    const tableCompPtd = aggregatePeriod(
      salesByStoreByDate,
      compScopedIds,
      bounds.ptd.startDate,
      asOf,
      bounds.lyPtd.startDate,
      bounds.lyPtd.endDate,
    );
    const tableCompQtd = aggregatePeriod(
      salesByStoreByDate,
      compScopedIds,
      bounds.qtd.startDate,
      asOf,
      bounds.lyQtd.startDate,
      bounds.lyQtd.endDate,
    );
    const tableCompYtd = aggregatePeriod(
      salesByStoreByDate,
      compScopedIds,
      bounds.ytd.startDate,
      asOf,
      bounds.lyYtd.startDate,
      bounds.lyYtd.endDate,
    );

    const systemDiffNotes: string[] = [];
    const systemDiff = {
      ptdSales: round2(reportSystemTotal.ptd.sales - tableSystemPtd.sales),
      qtdSales: round2(reportSystemTotal.qtd.sales - tableSystemQtd.sales),
      ytdSales: round2(reportSystemTotal.ytd.sales - tableSystemYtd.sales),
      ptdPct: toNullableDiff(reportSystemTotal.ptd.vsLY, tableSystemPtd.vsLY),
      qtdPct: toNullableDiff(reportSystemTotal.qtd.vsLY, tableSystemQtd.vsLY),
      ytdPct: toNullableDiff(reportSystemTotal.ytd.vsLY, tableSystemYtd.vsLY),
    };
    const systemHasDiff =
      isDifferentNumber(reportSystemTotal.ptd.sales, tableSystemPtd.sales) ||
      isDifferentNumber(reportSystemTotal.qtd.sales, tableSystemQtd.sales) ||
      isDifferentNumber(reportSystemTotal.ytd.sales, tableSystemYtd.sales) ||
      isDifferentNullablePct(reportSystemTotal.ptd.vsLY, tableSystemPtd.vsLY) ||
      isDifferentNullablePct(reportSystemTotal.qtd.vsLY, tableSystemQtd.vsLY) ||
      isDifferentNullablePct(reportSystemTotal.ytd.vsLY, tableSystemYtd.vsLY);
    if (systemHasDiff) {
      systemDiffNotes.push(
        `system_ids=${sortedSystemIds.length}; scoped_ids=${sortedScopedIds.length}`,
      );
    }

    rows.push({
      asOf,
      scope: "system_total",
      reportPtdSales: reportSystemTotal.ptd.sales,
      tablePtdSales: tableSystemPtd.sales,
      ptdSalesDiff: systemDiff.ptdSales,
      reportPtdVsLy: reportSystemTotal.ptd.vsLY,
      tablePtdVsLy: tableSystemPtd.vsLY,
      ptdVsLyDiff: systemDiff.ptdPct,
      reportQtdSales: reportSystemTotal.qtd.sales,
      tableQtdSales: tableSystemQtd.sales,
      qtdSalesDiff: systemDiff.qtdSales,
      reportQtdVsLy: reportSystemTotal.qtd.vsLY,
      tableQtdVsLy: tableSystemQtd.vsLY,
      qtdVsLyDiff: systemDiff.qtdPct,
      reportYtdSales: reportSystemTotal.ytd.sales,
      tableYtdSales: tableSystemYtd.sales,
      ytdSalesDiff: systemDiff.ytdSales,
      reportYtdVsLy: reportSystemTotal.ytd.vsLY,
      tableYtdVsLy: tableSystemYtd.vsLY,
      ytdVsLyDiff: systemDiff.ytdPct,
      hasDiff: systemHasDiff,
      notes: systemDiffNotes.join(" | "),
    });

    const compDiffNotes: string[] = [];
    const compDiff = {
      ptdSales: round2(reportCompTotal.ptd.sales - tableCompPtd.sales),
      qtdSales: round2(reportCompTotal.qtd.sales - tableCompQtd.sales),
      ytdSales: round2(reportCompTotal.ytd.sales - tableCompYtd.sales),
      ptdPct: toNullableDiff(reportCompTotal.ptd.vsLY, tableCompPtd.vsLY),
      qtdPct: toNullableDiff(reportCompTotal.qtd.vsLY, tableCompQtd.vsLY),
      ytdPct: toNullableDiff(reportCompTotal.ytd.vsLY, tableCompYtd.vsLY),
    };
    const compHasDiff =
      isDifferentNumber(reportCompTotal.ptd.sales, tableCompPtd.sales) ||
      isDifferentNumber(reportCompTotal.qtd.sales, tableCompQtd.sales) ||
      isDifferentNumber(reportCompTotal.ytd.sales, tableCompYtd.sales) ||
      isDifferentNullablePct(reportCompTotal.ptd.vsLY, tableCompPtd.vsLY) ||
      isDifferentNullablePct(reportCompTotal.qtd.vsLY, tableCompQtd.vsLY) ||
      isDifferentNullablePct(reportCompTotal.ytd.vsLY, tableCompYtd.vsLY);
    if (compHasDiff) {
      compDiffNotes.push(
        `comp_ids=${compScopedIds.length}; scoped_ids=${sortedScopedIds.length}`,
      );
    }

    rows.push({
      asOf,
      scope: "comp_total",
      reportPtdSales: reportCompTotal.ptd.sales,
      tablePtdSales: tableCompPtd.sales,
      ptdSalesDiff: compDiff.ptdSales,
      reportPtdVsLy: reportCompTotal.ptd.vsLY,
      tablePtdVsLy: tableCompPtd.vsLY,
      ptdVsLyDiff: compDiff.ptdPct,
      reportQtdSales: reportCompTotal.qtd.sales,
      tableQtdSales: tableCompQtd.sales,
      qtdSalesDiff: compDiff.qtdSales,
      reportQtdVsLy: reportCompTotal.qtd.vsLY,
      tableQtdVsLy: tableCompQtd.vsLY,
      qtdVsLyDiff: compDiff.qtdPct,
      reportYtdSales: reportCompTotal.ytd.sales,
      tableYtdSales: tableCompYtd.sales,
      ytdSalesDiff: compDiff.ytdSales,
      reportYtdVsLy: reportCompTotal.ytd.vsLY,
      tableYtdVsLy: tableCompYtd.vsLY,
      ytdVsLyDiff: compDiff.ytdPct,
      hasDiff: compHasDiff,
      notes: compDiffNotes.join(" | "),
    });
  }

  const totals = buildTotals(rows);
  const csv = toCsv(rows, totals);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, csv, "utf8");

  const diffRows = rows.filter((row) => row.hasDiff).length;
  console.log(
    `[plum:reconcile] done rows=${rows.length} rows_with_diff=${diffRows} output=${outputPath}`,
  );
}

main().catch((error) => {
  console.error("[plum:reconcile] failed", error);
  process.exit(1);
});
