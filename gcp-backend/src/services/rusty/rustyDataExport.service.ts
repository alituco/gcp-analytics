import {
  assertRustySalesRowsHaveTraffic,
  getRustyAuthoritativeDailySalesTrafficForDates,
} from "../../repositories/plumIngestion.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

const RUSTY_BRAND_KEY = "rusty_taco";

export const DAILY_SALES_TRAFFIC_EXPORT_COLUMNS = [
  "business_date",
  "store_number",
  "store_name",
  "franchisee_name",
  "daily_sales",
  "daily_traffic",
] as const;

export type DailySalesTrafficExportColumn =
  (typeof DAILY_SALES_TRAFFIC_EXPORT_COLUMNS)[number];

type ExportRow = {
  businessDate: string;
  storeNumber: string;
  storeName: string;
  franchiseeName: string;
  dailySales: string;
  dailyTraffic: string;
};

type ColumnDefinition = {
  id: DailySalesTrafficExportColumn;
  header: string;
  value: (row: ExportRow) => string;
};

export type DailySalesTrafficExportStore = {
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  franchiseeName: string;
  comp: boolean;
  hasRecentData: boolean;
};

const COLUMN_DEFINITIONS: ColumnDefinition[] = [
  {
    id: "business_date",
    header: "Business Date",
    value: (row) => row.businessDate,
  },
  {
    id: "store_number",
    header: "Store Number",
    value: (row) => row.storeNumber,
  },
  {
    id: "store_name",
    header: "Store Name",
    value: (row) => row.storeName,
  },
  {
    id: "franchisee_name",
    header: "Franchisee Name",
    value: (row) => row.franchiseeName,
  },
  {
    id: "daily_sales",
    header: "Daily Sales",
    value: (row) => row.dailySales,
  },
  {
    id: "daily_traffic",
    header: "Daily Traffic",
    value: (row) => row.dailyTraffic,
  },
];

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, "").trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function csvEscape(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function toCsv(rows: ExportRow[], columns: ColumnDefinition[]): string {
  const lines = [
    columns.map((column) => csvEscape(column.header)).join(","),
    ...rows.map((row) =>
      columns.map((column) => csvEscape(column.value(row))).join(","),
    ),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

function shiftYmdDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function listRustyDailySalesTrafficExportStores(input: {
  asOf: string;
  allowedStoreIds: number[];
}): Promise<DailySalesTrafficExportStore[]> {
  const allowedSet = new Set(input.allowedStoreIds);
  const activeWindowStart = shiftYmdDays(input.asOf, -13);

  const [storeMetadata, recentRows] = await Promise.all([
    getBrandStoreMetadata(RUSTY_BRAND_KEY),
    getRustyAuthoritativeDailySalesTrafficForDates(
      activeWindowStart,
      input.asOf,
      input.allowedStoreIds,
    ),
  ]);

  const storesWithRecentData = new Set<number>();
  for (const row of recentRows) {
    if (row.no_data) continue;
    const storeIdNum = normalizeStoreIdNum(row.store_key);
    if (storeIdNum === null) continue;
    storesWithRecentData.add(storeIdNum);
  }

  return storeMetadata
    .map((store) => {
      const storeIdNum = normalizeStoreIdNum(store.store_key);
      if (storeIdNum === null || !allowedSet.has(storeIdNum)) return null;
      return {
        storeIdNum,
        storeKey: store.store_key,
        displayName: store.display_name,
        franchiseeName: String(store.franchisee_name ?? "").trim(),
        comp: store.comp !== false,
        hasRecentData: storesWithRecentData.has(storeIdNum),
      };
    })
    .filter((store): store is DailySalesTrafficExportStore => store !== null)
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

export async function buildRustyDailySalesTrafficCsv(input: {
  startDate: string;
  endDate: string;
  storeIds: number[];
  columns: DailySalesTrafficExportColumn[];
}): Promise<{ csv: string; rowCount: number }> {
  const selectedColumnSet = new Set(input.columns);
  const selectedColumns = COLUMN_DEFINITIONS.filter((column) =>
    selectedColumnSet.has(column.id),
  );

  const [dailyRows, storeMetadata] = await Promise.all([
    getRustyAuthoritativeDailySalesTrafficForDates(
      input.startDate,
      input.endDate,
      input.storeIds,
    ),
    getBrandStoreMetadata(RUSTY_BRAND_KEY),
  ]);

  const storeMetaByStoreIdNum = new Map<
    number,
    {
      franchiseeName: string;
      storeName: string;
    }
  >();
  for (const store of storeMetadata) {
    const storeIdNum = normalizeStoreIdNum(store.store_key);
    if (storeIdNum === null) continue;
    storeMetaByStoreIdNum.set(storeIdNum, {
      franchiseeName: String(store.franchisee_name ?? "").trim(),
      storeName: String(store.display_name ?? "").trim(),
    });
  }

  assertRustySalesRowsHaveTraffic(dailyRows);

  const rows = dailyRows
    .filter((row) => !row.no_data)
    .map((row) => {
      const storeIdNum = normalizeStoreIdNum(row.store_key);
      const netSales = parseNumber(row.net_sales) ?? 0;
      const traffic = parseNumber(row.trans_count) ?? 0;
      return {
        businessDate: row.business_date,
        storeNumber: storeIdNum ? String(storeIdNum) : row.store_key,
        storeName:
          storeIdNum === null
            ? ""
            : (storeMetaByStoreIdNum.get(storeIdNum)?.storeName ?? ""),
        franchiseeName:
          storeIdNum === null
            ? ""
            : (storeMetaByStoreIdNum.get(storeIdNum)?.franchiseeName ?? ""),
        dailySales: netSales.toFixed(2),
        dailyTraffic: String(Math.trunc(Math.max(0, traffic))),
      };
    })
    .sort((a, b) => {
      if (a.businessDate !== b.businessDate) {
        return a.businessDate.localeCompare(b.businessDate);
      }
      return Number(a.storeNumber) - Number(b.storeNumber);
    });

  return {
    csv: toCsv(rows, selectedColumns),
    rowCount: rows.length,
  };
}
