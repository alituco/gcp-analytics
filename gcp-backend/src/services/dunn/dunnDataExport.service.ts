import { pool } from "../../config/db";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

const DUNN_BRAND_KEY = "dunn_brothers";

export const DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS = [
  "business_date",
  "store_number",
  "store_name",
  "franchisee_name",
  "daily_sales",
  "daily_traffic",
] as const;

export type DunnDailySalesTrafficExportColumn =
  (typeof DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS)[number];

type DunnServingRow = {
  business_date: string;
  store_key: string;
  net_sales_cents: string | number | null;
  check_count: string | number | null;
};

type ExportRow = {
  businessDate: string;
  storeNumber: string;
  storeName: string;
  franchiseeName: string;
  dailySales: string;
  dailyTraffic: string;
};

type ColumnDefinition = {
  id: DunnDailySalesTrafficExportColumn;
  header: string;
  value: (row: ExportRow) => string;
};

export type DunnDailySalesTrafficExportStore = {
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

const DUNN_SERVING_ROWS_SQL = `
SELECT
  d.business_date::text AS business_date,
  s.store_key,
  d.net_sales_cents,
  d.check_count
FROM serving.fact_store_day d
JOIN public.stores s
  ON s.id = d.store_id
 AND s.brand_key = d.brand_key
WHERE d.brand_key = $1
  AND d.business_date BETWEEN $2::date AND $3::date
  AND s.store_key ~ '^[0-9]+$'
  AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
ORDER BY
  d.business_date,
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
`.trim();

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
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

function rowsToCsv(rows: ExportRow[], columns: ColumnDefinition[]): string {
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
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function getDunnServingRows(input: {
  startDate: string;
  endDate: string;
  storeIds: number[];
}): Promise<DunnServingRow[]> {
  const { rows } = await pool.query<DunnServingRow>(DUNN_SERVING_ROWS_SQL, [
    DUNN_BRAND_KEY,
    input.startDate,
    input.endDate,
    input.storeIds,
  ]);
  return rows;
}

export async function listDunnDailySalesTrafficExportStores(input: {
  asOf: string;
  allowedStoreIds: number[];
}): Promise<DunnDailySalesTrafficExportStore[]> {
  const allowedSet = new Set(input.allowedStoreIds);
  const activeWindowStart = shiftYmdDays(input.asOf, -13);

  const [storeMetadata, recentRows] = await Promise.all([
    getBrandStoreMetadata(DUNN_BRAND_KEY),
    getDunnServingRows({
      startDate: activeWindowStart,
      endDate: input.asOf,
      storeIds: input.allowedStoreIds,
    }),
  ]);

  const storesWithRecentData = new Set<number>();
  for (const row of recentRows) {
    const storeIdNum = normalizeStoreIdNum(row.store_key);
    if (storeIdNum !== null) storesWithRecentData.add(storeIdNum);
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
    .filter(
      (store): store is DunnDailySalesTrafficExportStore => store !== null,
    )
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

export async function buildDunnDailySalesTrafficCsv(input: {
  startDate: string;
  endDate: string;
  storeIds: number[];
  columns: DunnDailySalesTrafficExportColumn[];
}): Promise<{ csv: string; rowCount: number }> {
  const selectedColumnSet = new Set(input.columns);
  const selectedColumns = COLUMN_DEFINITIONS.filter((column) =>
    selectedColumnSet.has(column.id),
  );

  const [servingRows, storeMetadata] = await Promise.all([
    getDunnServingRows(input),
    getBrandStoreMetadata(DUNN_BRAND_KEY),
  ]);

  const storeMetaByStoreIdNum = new Map<
    number,
    { franchiseeName: string; storeName: string }
  >();
  for (const store of storeMetadata) {
    const storeIdNum = normalizeStoreIdNum(store.store_key);
    if (storeIdNum === null) continue;
    storeMetaByStoreIdNum.set(storeIdNum, {
      franchiseeName: String(store.franchisee_name ?? "").trim(),
      storeName: String(store.display_name ?? "").trim(),
    });
  }

  const rows = servingRows.map((row) => {
    const storeIdNum = normalizeStoreIdNum(row.store_key);
    const netSalesCents = parseNumber(row.net_sales_cents) ?? 0;
    const traffic = parseNumber(row.check_count) ?? 0;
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
      dailySales: (netSalesCents / 100).toFixed(2),
      dailyTraffic: String(Math.trunc(Math.max(0, traffic))),
    };
  });

  return {
    csv: rowsToCsv(rows, selectedColumns),
    rowCount: rows.length,
  };
}

export const dunnDataExportTestUtils = {
  servingRowsSql: DUNN_SERVING_ROWS_SQL,
  rowsToCsv,
};
