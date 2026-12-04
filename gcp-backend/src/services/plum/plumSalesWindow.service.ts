import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  listEnabledPlumIngestionStores,
  markPlumIngestionRunRunning,
  updatePlumIngestionRunProgress,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  runDunnPlumDailySalesReport,
  runMooyahPlumDailySalesReport,
  type PlumStoreNetSales,
} from "./rustyPlumProxy.service";

const MIN_BUSINESS_DATE = "2025-01-01";
const BATCH_SIZE = 50;
type WindowBrand = "mooyah" | "dunn_brothers";

export type PlumWindowRunOptions = {
  lookbackDays?: number;
  alertRecipients?: string[];
  dryRun?: boolean;
};

type PlumSalesRow = {
  brandKey: WindowBrand;
  storeKey: string;
  storeId: number;
  businessDate: string;
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  scrapedAt: Date;
  noData: boolean;
  source: "plum_pos";
};

function shiftYmd(ymd: string, deltaDays: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

export function buildWindowDates(
  anchorDate: string,
  lookbackDays: number,
): string[] {
  const safeLookback = Math.max(1, Math.min(35, Math.trunc(lookbackDays)));
  const dates: string[] = [];
  for (let offset = safeLookback - 1; offset >= 0; offset -= 1) {
    const value = shiftYmd(anchorDate, -offset);
    if (value >= MIN_BUSINESS_DATE) dates.push(value);
  }
  return dates;
}

export function normalizeStoreKey(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const digits = text.replace(/\D/g, "");
  if (!digits) return text;
  return String(Number.parseInt(digits, 10));
}

function parseMoney(raw: unknown): string {
  const value = Number(
    String(raw ?? "")
      .replace(/[,$]/g, "")
      .trim(),
  );
  return Number.isFinite(value) && value >= 0 ? value.toFixed(2) : "0.00";
}

function parseTransactions(raw: unknown): number {
  const value = Number(
    String(raw ?? "")
      .replace(/,/g, "")
      .trim(),
  );
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

export function addFailure(
  failures: Map<string, DbPlumIngestionRunFailedRow>,
  storeKey: string,
  reason: string,
): void {
  const normalizedStoreKey = storeKey || "unknown";
  const key = `${normalizedStoreKey}|${reason}`;
  if (!failures.has(key)) {
    failures.set(key, { storeKey: normalizedStoreKey, reason });
  }
}

function mooyahSalesMetricError(row: PlumStoreNetSales): string | null {
  // PostgreSQL stores numeric(14,2) nonnegative money and an integer transaction count.
  // Keep source errors visible without overwriting a previously stored store-day.
  for (const field of ["net_sales", "gross_sales", "tax"] as const) {
    const value = row[field] ?? "";
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) return `invalid_${field}`;
    if (Number(value) < 0)
      return `negative_${field}_outside_storage_range:${value}`;
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(value))
      return `${field}_outside_storage_range`;
  }
  if (
    !/^\d+$/.test(row.trans_count ?? "") ||
    Number(row.trans_count) > 2_147_483_647
  )
    return "invalid_trans_count";
  return null;
}

export function createSalesWindowAudit() {
  return {
    counts: { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 },
    failures: new Map<string, DbPlumIngestionRunFailedRow>(),
    upsertedRows: [] as DbPlumIngestionRunUpsertedRow[],
  };
}

export async function ingestPlumSalesWindow(input: {
  brandKey: WindowBrand;
  runId: number;
  targetBusiDate: string;
  windowDates: string[];
  dryRun?: boolean;
  audit: ReturnType<typeof createSalesWindowAudit>;
}) {
  const { brandKey, runId, targetBusiDate, windowDates, dryRun } = input;
  const { failures, counts, upsertedRows } = input.audit;
  const windowStart = windowDates[0] ?? targetBusiDate;
  const report =
    brandKey === "mooyah"
      ? runMooyahPlumDailySalesReport
      : runDunnPlumDailySalesReport;
  const expectedStores = await listEnabledPlumIngestionStores(brandKey);
  if (expectedStores.length === 0) {
    throw new Error(`${brandKey} Plum ingestion store checklist is empty`);
  }

  if (
    brandKey === "mooyah" &&
    expectedStores.some(
      (store) =>
        !/^\d+$/.test(store.store_key) ||
        !Number.isSafeInteger(Number(store.store_key)) ||
        Number(store.store_key) <= 0,
    )
  ) {
    throw new Error(
      "MOOYAH Plum ingestion roster contains an invalid restaurant number",
    );
  }
  const expectedByKey = new Map(
    expectedStores.map((store) => [normalizeStoreKey(store.store_key), store]),
  );
  if (brandKey === "mooyah" && expectedByKey.size !== expectedStores.length) {
    throw new Error(
      "MOOYAH Plum ingestion roster contains duplicate restaurant numbers",
    );
  }
  const expectedStoreKeys = [...expectedByKey.keys()];
  const expectedStoreNumbers = expectedStoreKeys
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isFinite(value) && value > 0);

  counts.rowsAttempted = expectedStores.length * windowDates.length;
  if (brandKey === "dunn_brothers") await markPlumIngestionRunRunning(runId);
  await updatePlumIngestionRunProgress(runId, counts, brandKey === "mooyah");
  console.log(
    `[plum-ingestion/${brandKey}] run=${runId} target=${targetBusiDate} window=${windowStart}..${targetBusiDate} stores=${expectedStores.length}`,
  );

  const payload = await report(targetBusiDate, expectedStoreNumbers, {
    lookbackDays: windowDates.length,
    queuePriority: dryRun ? "dry_run" : "production",
  });
  if (
    brandKey === "mooyah" &&
    (payload.reportType !== "mooyah_daily_sales" ||
      payload.stores.some((row) => row.org !== "mooyah"))
  ) {
    throw new Error(
      "MOOYAH sales response did not match the requested brand and report",
    );
  }
  const scrapedAt =
    brandKey === "mooyah" ? new Date(payload.generatedAt) : new Date();
  if (!Number.isFinite(scrapedAt.getTime()))
    throw new Error("Invalid sales report generation timestamp");
  const allowedDates = new Set(windowDates);
  const rowsByStoreDate = new Map<string, PlumSalesRow>();

  for (const failed of payload.failedStores ?? []) {
    addFailure(failures, normalizeStoreKey(failed.storeKey), failed.reason);
  }

  for (const store of payload.stores) {
    const storeKey = normalizeStoreKey(store.store_id);
    const businessDate = String(store.busiDate ?? "").slice(0, 10);
    if (!storeKey || !expectedByKey.has(storeKey)) continue;
    if (!allowedDates.has(businessDate)) continue;

    const expectedStore = expectedByKey.get(storeKey);
    if (!expectedStore) continue;
    const statusCode = String(store.status_code ?? "").trim();
    if (statusCode !== "200" && statusCode !== "no_data") {
      addFailure(
        failures,
        storeKey,
        `${businessDate}:http_${statusCode || "unknown"}`,
      );
      continue;
    }

    if (brandKey === "mooyah") {
      const metricError = mooyahSalesMetricError(store);
      if (metricError) {
        addFailure(failures, storeKey, `${businessDate}:${metricError}`);
        continue;
      }
    }
    const netSales = parseMoney(store.net_sales);
    const grossSales = parseMoney(store.gross_sales);
    const tax = parseMoney(store.tax);
    const transCount = parseTransactions(store.trans_count);
    const noData =
      statusCode === "no_data" ||
      (netSales === "0.00" &&
        grossSales === "0.00" &&
        tax === "0.00" &&
        transCount === 0);

    rowsByStoreDate.set(`${storeKey}|${businessDate}`, {
      brandKey,
      storeKey,
      storeId: expectedStore.store_id,
      businessDate,
      transCount,
      netSales,
      grossSales,
      tax,
      scrapedAt,
      noData,
      source: "plum_pos",
    });
  }

  for (const storeKey of expectedStoreKeys) {
    for (const businessDate of windowDates) {
      const key = `${storeKey}|${businessDate}`;
      if (!rowsByStoreDate.has(key)) {
        addFailure(failures, storeKey, `${businessDate}:missing_row`);
      }
    }
  }

  const rows = [...rowsByStoreDate.values()];
  counts.rowsFailed = Math.max(0, counts.rowsAttempted - rowsByStoreDate.size);
  if (rows.length === 0) {
    throw new Error(
      `${brandKey} Plum scrape returned no usable rows for ${windowStart}..${targetBusiDate}`,
    );
  }

  // Match Rusty's dry-run semantics: it is a short-window ingestion that
  // persists report data, while queue priority controls when it is scraped.
  for (let index = 0; index < rows.length; index += BATCH_SIZE) {
    const batch = rows.slice(index, index + BATCH_SIZE);
    const saved = await upsertPlumDailyStoreSales(
      batch,
      brandKey === "mooyah" ? runId : undefined,
    );
    const inputByKey = new Map(
      batch.map((row) => [`${row.storeId}|${row.businessDate}`, row]),
    );
    for (const row of saved) {
      const input = inputByKey.get(`${row.store_id}|${row.business_date}`);
      upsertedRows.push({
        storeId: row.store_id,
        storeKey: input?.storeKey ?? String(row.store_id),
        businessDate: row.business_date,
        transCount: row.trans_count,
        netSales: row.net_sales,
        grossSales: row.gross_sales,
        tax: row.tax,
        noData: row.no_data,
        source: row.source,
      });
    }
    if (brandKey === "mooyah" && saved.length !== batch.length) {
      const written = new Set(
        saved.map((row) => `${row.store_id}|${row.business_date}`),
      );
      for (const row of batch) {
        if (!written.has(`${row.storeId}|${row.businessDate}`)) {
          addFailure(
            failures,
            row.storeKey,
            `${row.businessDate}:write_skipped_by_run_or_source_policy`,
          );
        }
      }
    }
    counts.rowsUpserted += saved.length;
    await updatePlumIngestionRunProgress(runId, counts, brandKey === "mooyah");
  }

  return {
    expectedStores,
    expectedByKey,
    expectedStoreNumbers,
    allowedDates,
    payload,
  };
}
