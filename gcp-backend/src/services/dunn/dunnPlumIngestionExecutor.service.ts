import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  listEnabledPlumIngestionStores,
  markPlumIngestionRunFailed,
  markPlumIngestionRunPartial,
  markPlumIngestionRunRunning,
  markPlumIngestionRunSucceeded,
  updatePlumIngestionRunProgress,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  formatPlumError,
  runDunnPlumDailySalesReport,
} from "../plum/rustyPlumProxy.service";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import { refreshDunnDailyStoreSales } from "./dunnDailyStoreSalesRefresh.service";

const BRAND_KEY = "dunn_brothers";
const MIN_BUSINESS_DATE = "2025-01-01";
const DEFAULT_LOOKBACK_DAYS = 7;
const BATCH_SIZE = 50;

type DunnRunOptions = {
  lookbackDays?: number;
  alertRecipients?: string[];
  dryRun?: boolean;
};

type DunnStoreRow = {
  brandKey: typeof BRAND_KEY;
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

function buildWindowDates(anchorDate: string, lookbackDays: number): string[] {
  const safeLookback = Math.max(1, Math.min(35, Math.trunc(lookbackDays)));
  const dates: string[] = [];
  for (let offset = safeLookback - 1; offset >= 0; offset -= 1) {
    const value = shiftYmd(anchorDate, -offset);
    if (value >= MIN_BUSINESS_DATE) dates.push(value);
  }
  return dates;
}

function normalizeStoreKey(raw: unknown): string {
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

function addFailure(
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

export async function executeDunnPlumIngestion(
  runId: number,
  targetBusiDate: string,
  options: DunnRunOptions = {},
): Promise<void> {
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const windowDates = buildWindowDates(targetBusiDate, lookbackDays);
  const windowStart = windowDates[0] ?? targetBusiDate;
  const counts = { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 };
  const failures = new Map<string, DbPlumIngestionRunFailedRow>();
  const upsertedRows: DbPlumIngestionRunUpsertedRow[] = [];

  try {
    const expectedStores = await listEnabledPlumIngestionStores(BRAND_KEY);
    if (expectedStores.length === 0) {
      throw new Error("Dunn Plum ingestion store checklist is empty");
    }

    const expectedByKey = new Map(
      expectedStores.map((store) => [
        normalizeStoreKey(store.store_key),
        store,
      ]),
    );
    const expectedStoreKeys = [...expectedByKey.keys()];
    const expectedStoreNumbers = expectedStoreKeys
      .map((value) => Number.parseInt(value, 10))
      .filter((value) => Number.isFinite(value) && value > 0);

    counts.rowsAttempted = expectedStores.length * windowDates.length;
    await markPlumIngestionRunRunning(runId);
    await updatePlumIngestionRunProgress(runId, counts);
    console.log(
      `[dunn-plum-ingestion] run=${runId} target=${targetBusiDate} window=${windowStart}..${targetBusiDate} stores=${expectedStores.length}`,
    );

    const payload = await runDunnPlumDailySalesReport(
      targetBusiDate,
      expectedStoreNumbers,
      {
        lookbackDays: windowDates.length,
        queuePriority: options.dryRun ? "dry_run" : "production",
      },
    );
    const scrapedAt = new Date();
    const allowedDates = new Set(windowDates);
    const rowsByStoreDate = new Map<string, DunnStoreRow>();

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
        brandKey: BRAND_KEY,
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
    counts.rowsFailed = Math.max(
      0,
      counts.rowsAttempted - rowsByStoreDate.size,
    );
    if (rows.length === 0) {
      throw new Error(
        `Dunn Plum scrape returned no usable rows for ${windowStart}..${targetBusiDate}`,
      );
    }

    if (options.dryRun) {
      for (const row of rows) {
        upsertedRows.push({
          storeId: row.storeId,
          storeKey: row.storeKey,
          businessDate: row.businessDate,
          transCount: row.transCount,
          netSales: row.netSales,
          grossSales: row.grossSales,
          tax: row.tax,
          noData: row.noData,
          source: row.source,
        });
      }
      counts.rowsUpserted = rows.length;
      await updatePlumIngestionRunProgress(runId, counts);
    } else {
      for (let index = 0; index < rows.length; index += BATCH_SIZE) {
        const batch = rows.slice(index, index + BATCH_SIZE);
        const saved = await upsertPlumDailyStoreSales(batch);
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
        counts.rowsUpserted += saved.length;
        await updatePlumIngestionRunProgress(runId, counts);
      }

      await refreshDunnDailyStoreSales(windowStart, targetBusiDate);
    }

    const failedRows = [...failures.values()];

    if (counts.rowsFailed > 0) {
      const summary = `${counts.rowsFailed} Dunn store-day(s) were missing; valid rows ${options.dryRun ? "were usable" : "were saved"}`;
      await markPlumIngestionRunPartial(runId, counts, summary, {
        failedRows,
        upsertedRows,
      });
      await sendPlumFailureAlert({
        brandKey: BRAND_KEY,
        source: "plum_ingestion_partial",
        summary,
        detail: failedRows
          .slice(0, 100)
          .map((row) => `- ${row.storeKey}: ${row.reason}`)
          .join("\n"),
        metadata: {
          runId,
          targetBusiDate,
          windowStart,
          expectedStores: expectedStores.length,
          rowsUpserted: counts.rowsUpserted,
          dryRun: options.dryRun === true,
          rawArchivePath: payload.rawArchivePath,
        },
        dedupeKey: `dunn_plum_partial:${runId}:${targetBusiDate}`,
        recipients: options.alertRecipients,
      });
      return;
    }

    await markPlumIngestionRunSucceeded(runId, counts, "plum_pos", {
      failedRows,
      upsertedRows,
    });
    console.log(
      `[dunn-plum-ingestion] run=${runId} completed rows=${counts.rowsUpserted} dry_run=${options.dryRun === true}`,
    );
  } catch (error) {
    const detail = formatPlumError(error);
    const failedRows = [...failures.values()];
    counts.rowsFailed = Math.max(failedRows.length, counts.rowsFailed);
    await markPlumIngestionRunFailed(runId, detail, counts, {
      failedRows,
      upsertedRows,
    }).catch((markError) => {
      console.error(
        `[dunn-plum-ingestion] run=${runId} failed to mark run failed`,
        markError,
      );
    });
    await sendPlumFailureAlert({
      brandKey: BRAND_KEY,
      source: "plum_ingestion_run_failed",
      summary: "Dunn sales ingestion failed",
      detail,
      metadata: {
        runId,
        targetBusiDate,
        windowStart,
        rowsAttempted: counts.rowsAttempted,
        rowsUpserted: counts.rowsUpserted,
        rowsFailed: counts.rowsFailed,
        dryRun: options.dryRun === true,
      },
      dedupeKey: `dunn_plum_failed:${runId}:${targetBusiDate}`,
      recipients: options.alertRecipients,
    });
  }
}
