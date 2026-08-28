import {
  getDunnDailyReportMetricRows,
  listDunnDailyReportStores,
  type DunnDailyReportMetricRow,
} from "../../repositories/dunnDailyReport.repo";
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

type ExportStoreDetails = {
  franchiseeName: string;
  storeName: string;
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

function buildStoreDetailsById(
  stores: Awaited<ReturnType<typeof listDunnDailyReportStores>>,
  metadata: Awaited<ReturnType<typeof getBrandStoreMetadata>>,
): Map<number, ExportStoreDetails> {
  const franchiseeByStoreId = new Map<number, string>();
  for (const store of metadata) {
    const storeIdNum = normalizeStoreIdNum(store.store_key);
    if (storeIdNum === null) continue;
    franchiseeByStoreId.set(
      storeIdNum,
      String(store.franchisee_name ?? "").trim(),
    );
  }

  return new Map(
    stores.map((store) => [
      store.storeIdNum,
      {
        franchiseeName: franchiseeByStoreId.get(store.storeIdNum) ?? "",
        storeName: String(store.displayName ?? "").trim(),
      },
    ]),
  );
}

function buildExportRows(
  metricRows: DunnDailyReportMetricRow[],
  storeDetailsById: ReadonlyMap<number, ExportStoreDetails>,
): ExportRow[] {
  return [...metricRows]
    .sort(
      (a, b) =>
        a.businessDate.localeCompare(b.businessDate) ||
        a.storeIdNum - b.storeIdNum,
    )
    .map((row) => {
      const netSales = parseNumber(row.netSales) ?? 0;
      const traffic = parseNumber(row.transactions) ?? 0;
      const storeDetails = storeDetailsById.get(row.storeIdNum);
      return {
        businessDate: row.businessDate,
        storeNumber: String(row.storeIdNum),
        storeName: storeDetails?.storeName ?? "",
        franchiseeName: storeDetails?.franchiseeName ?? "",
        dailySales: netSales.toFixed(2),
        dailyTraffic: String(Math.trunc(Math.max(0, traffic))),
      };
    });
}

export async function listDunnDailySalesTrafficExportStores(input: {
  asOf: string;
  allowedStoreIds: number[];
}): Promise<DunnDailySalesTrafficExportStore[]> {
  const allowedSet = new Set(input.allowedStoreIds);
  const activeWindowStart = shiftYmdDays(input.asOf, -13);

  const [reportStores, storeMetadata, recentRows] = await Promise.all([
    listDunnDailyReportStores(),
    getBrandStoreMetadata(DUNN_BRAND_KEY),
    getDunnDailyReportMetricRows({
      startDate: activeWindowStart,
      endDate: input.asOf,
      storeIds: input.allowedStoreIds,
    }),
  ]);

  const storesWithRecentData = new Set<number>();
  for (const row of recentRows) {
    storesWithRecentData.add(row.storeIdNum);
  }

  const storeDetailsById = buildStoreDetailsById(reportStores, storeMetadata);

  return reportStores
    .map((store) => {
      if (!allowedSet.has(store.storeIdNum)) return null;
      return {
        storeIdNum: store.storeIdNum,
        storeKey: store.storeKey,
        displayName: store.displayName,
        franchiseeName:
          storeDetailsById.get(store.storeIdNum)?.franchiseeName ?? "",
        comp: store.comp !== false,
        hasRecentData: storesWithRecentData.has(store.storeIdNum),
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

  const [reportStores, storeMetadata] = await Promise.all([
    listDunnDailyReportStores(),
    getBrandStoreMetadata(DUNN_BRAND_KEY),
  ]);
  const requestedStoreIds = new Set(input.storeIds);
  const selectedStores = reportStores.filter((store) =>
    requestedStoreIds.has(store.storeIdNum),
  );
  const selectedStoreIds = new Set(
    selectedStores.map((store) => store.storeIdNum),
  );
  const missingStoreIds = input.storeIds.filter(
    (storeId) => !selectedStoreIds.has(storeId),
  );
  if (missingStoreIds.length > 0) {
    throw new Error(
      `unknown or inactive Dunn stores: ${missingStoreIds.join(", ")}`,
    );
  }

  const metricRows = await getDunnDailyReportMetricRows({
    startDate: input.startDate,
    endDate: input.endDate,
    storeIds: selectedStores.map((store) => store.storeIdNum),
  });
  const rows = buildExportRows(
    metricRows,
    buildStoreDetailsById(selectedStores, storeMetadata),
  );

  return {
    csv: rowsToCsv(rows, selectedColumns),
    rowCount: rows.length,
  };
}

export const dunnDataExportTestUtils = {
  buildExportRows,
  rowsToCsv,
};
