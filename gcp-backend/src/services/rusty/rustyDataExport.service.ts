import { getPlumDailySalesForDates } from "../../repositories/plumIngestion.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

const RUSTY_BRAND_KEY = "rusty_taco";

export const DAILY_SALES_TRAFFIC_EXPORT_COLUMNS = [
  "business_date",
  "store_number",
  "franchisee_name",
  "daily_sales",
  "daily_traffic",
] as const;

export type DailySalesTrafficExportColumn =
  (typeof DAILY_SALES_TRAFFIC_EXPORT_COLUMNS)[number];

type ExportRow = {
  businessDate: string;
  storeNumber: string;
  franchiseeName: string;
  dailySales: string;
  dailyTraffic: string;
};

type ColumnDefinition = {
  id: DailySalesTrafficExportColumn;
  header: string;
  value: (row: ExportRow) => string;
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

  const [plumRows, storeMetadata] = await Promise.all([
    getPlumDailySalesForDates(
      RUSTY_BRAND_KEY,
      input.startDate,
      input.endDate,
      input.storeIds,
    ),
    getBrandStoreMetadata(RUSTY_BRAND_KEY),
  ]);

  const franchiseeByStoreIdNum = new Map<number, string>();
  for (const store of storeMetadata) {
    const storeIdNum = normalizeStoreIdNum(store.store_key);
    if (storeIdNum === null) continue;
    franchiseeByStoreIdNum.set(
      storeIdNum,
      String(store.franchisee_name ?? "").trim(),
    );
  }

  const rows = plumRows
    .filter((row) => !row.no_data)
    .map((row) => {
      const storeIdNum = normalizeStoreIdNum(row.store_key);
      const netSales = parseNumber(row.net_sales) ?? 0;
      const traffic = parseNumber(row.trans_count) ?? 0;
      return {
        businessDate: row.business_date,
        storeNumber: storeIdNum ? String(storeIdNum) : row.store_key,
        franchiseeName:
          storeIdNum === null
            ? ""
            : (franchiseeByStoreIdNum.get(storeIdNum) ?? ""),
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
