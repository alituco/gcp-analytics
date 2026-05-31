/**
 * Plum ingestion executor — orchestrates the actual scrape + DB insert.
 *
 * Flow:
 *   1. Mark run as "running"
 *   2. Call the Python host-service /rusty_plum_daily_flash_report endpoint
 *      (which handles cookies, 401 retry, Selenium session refresh)
 *   3. Parse the response: extract cshMain per store
 *   4. Look up store_key → stores.id
 *   5. Upsert rows into plum_daily_store_sales
 *   6. Fetch + upsert labor into plum_daily_store_labor
 *   7. Mark run as "succeeded" (or "failed")
 */

import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  lookupStoreIdsByKey,
  markPlumIngestionRunFailed,
  markPlumIngestionRunRunning,
  markPlumIngestionRunSucceeded,
  updatePlumIngestionRunProgress,
  upsertPlumDailyStoreLabor,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  runRustyPlumDailyFlashReport,
  runRustyPlumDailyLaborReport,
  type PlumSessionPayload,
} from "../plum/rustyPlumProxy.service";
import { runRustyPlumAltametricsDailyFlashReport } from "../plum/rustyPlumAltametricsIngestionTest.service";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";

const BRAND_KEY = "rusty_taco";
const DEFAULT_SALES_LOOKBACK_DAYS = 7;
const MIN_BUSINESS_DATE = "2025-01-01";

type StoreUpsertRow = {
  brandKey: string;
  storeKey: string;
  storeId: number;
  businessDate: string;
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  scrapedAt: Date;
  noData: boolean;
  source: "plum_pos" | "altametrics";
};

type StoreLaborUpsertRow = {
  brandKey: string;
  storeKey: string;
  storeId: number;
  businessDate: string;
  laborHours: string;
  laborCost: string;
  laborPctNetSales: string | null;
  guestPerLaborHour: string | null;
  ordersPerLaborHour: string | null;
  scrapedAt: Date;
  noData: boolean;
  source: "plum_pos" | "altametrics";
  rawPayload: string | null;
};

/**
 * Parse a Plum net_sales/gross_sales string to a dollar amount string
 * safe for numeric(14,2). Returns "0.00" for empty/invalid.
 */
function parseMoney(raw: string | undefined | null): string {
  if (!raw) return "0.00";
  const cleaned = raw.replace(/[,$]/g, "").trim();
  if (!cleaned) return "0.00";
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return "0.00";
  return n.toFixed(2);
}

function parseTransCount(raw: string | undefined | null): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,$]/g, "").trim();
  if (!cleaned) return 0;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function parseNullableNumber(
  raw: string | undefined | null,
  decimals: number,
): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[,$]/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  return n.toFixed(decimals);
}

function parseBool(raw: unknown): boolean {
  if (raw === true || raw === 1 || raw === "1") return true;
  if (typeof raw !== "string") return false;
  const text = raw.trim().toLowerCase();
  return text === "true" || text === "yes";
}

function parseRawPayload(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

function normalizeStoreKey(raw: string | undefined | null): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const digits = text.replace(/\D/g, "");
  if (!digits) return text;
  return String(Number.parseInt(digits, 10));
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = Number.parseInt(String(process.env[name] ?? fallback), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function buildLookbackDates(
  anchorDate: string,
  lookbackDays: number,
): string[] {
  const safeLookback =
    Number.isFinite(lookbackDays) && lookbackDays > 0
      ? Math.floor(lookbackDays)
      : 1;
  const out: string[] = [];
  for (let i = 0; i < safeLookback; i += 1) {
    const ymd = shiftYmd(anchorDate, -i);
    if (ymd < MIN_BUSINESS_DATE) break;
    out.push(ymd);
  }
  return out.length > 0 ? out : [anchorDate];
}

function withDateOnFailedRows(
  rows: DbPlumIngestionRunFailedRow[],
  ymd: string,
  reasonPrefix = "",
): DbPlumIngestionRunFailedRow[] {
  return rows.map((row) => ({
    storeKey: row.storeKey,
    reason: `${ymd}:${reasonPrefix}${row.reason}`,
  }));
}

type BuildRowsResult = {
  rows: StoreUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
};

type BuildLaborRowsResult = {
  rows: StoreLaborUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
};

async function buildUpsertRowsFromPayload(input: {
  payload: PlumSessionPayload;
  targetBusiDate: string;
  scrapedAt: Date;
  source: "plum_pos" | "altametrics";
}): Promise<BuildRowsResult> {
  const stores = input.payload.stores;
  const storeKeys = [
    ...new Set(
      stores.map((s) => normalizeStoreKey(s.store_id)).filter(Boolean),
    ),
  ];
  const storeKeyToDbId = await lookupStoreIdsByKey(BRAND_KEY, storeKeys);

  const rows: StoreUpsertRow[] = [];
  const failedStores: DbPlumIngestionRunFailedRow[] = [];

  for (const store of stores) {
    const statusCode = String(store.status_code || "").trim();
    const storeKey = normalizeStoreKey(store.store_id);
    if (!storeKey) {
      failedStores.push({ storeKey: "unknown", reason: "missing_store_key" });
      continue;
    }
    const dbStoreId = storeKeyToDbId.get(storeKey);

    if (!dbStoreId) {
      failedStores.push({ storeKey, reason: "no_db_store" });
      continue;
    }

    if (statusCode === "401") {
      failedStores.push({ storeKey, reason: "auth_401" });
      continue;
    }

    if (statusCode !== "200" && statusCode !== "no_data") {
      failedStores.push({
        storeKey,
        reason: `http_${statusCode || "unknown"}`,
      });
      continue;
    }

    const netSales = parseMoney(store.net_sales);
    const grossSales = parseMoney(store.gross_sales);
    const tax = parseMoney(store.tax);
    const transCount = parseTransCount(store.trans_count);

    const isNoData =
      statusCode === "no_data" ||
      (netSales === "0.00" &&
        grossSales === "0.00" &&
        tax === "0.00" &&
        transCount === 0);

    rows.push({
      brandKey: BRAND_KEY,
      storeKey,
      storeId: dbStoreId,
      businessDate: input.targetBusiDate,
      transCount,
      netSales,
      grossSales,
      tax,
      scrapedAt: input.scrapedAt,
      noData: isNoData,
      source: input.source,
    });
  }

  return { rows, failedStores };
}

async function buildLaborUpsertRowsFromPayload(input: {
  payload: PlumSessionPayload;
  targetBusiDate: string;
  scrapedAt: Date;
  source: "plum_pos" | "altametrics";
}): Promise<BuildLaborRowsResult> {
  const stores = input.payload.stores;
  const storeKeys = [
    ...new Set(
      stores.map((s) => normalizeStoreKey(s.store_id)).filter(Boolean),
    ),
  ];
  const storeKeyToDbId = await lookupStoreIdsByKey(BRAND_KEY, storeKeys);

  const rows: StoreLaborUpsertRow[] = [];
  const failedStores: DbPlumIngestionRunFailedRow[] = [];

  for (const store of stores) {
    const statusCode = String(store.status_code || "").trim();
    const storeKey = normalizeStoreKey(store.store_id);
    if (!storeKey) {
      failedStores.push({ storeKey: "unknown", reason: "missing_store_key" });
      continue;
    }
    const dbStoreId = storeKeyToDbId.get(storeKey);
    if (!dbStoreId) {
      failedStores.push({ storeKey, reason: "no_db_store" });
      continue;
    }
    if (statusCode === "401") {
      failedStores.push({ storeKey, reason: "auth_401" });
      continue;
    }
    if (statusCode !== "200" && statusCode !== "no_data") {
      failedStores.push({
        storeKey,
        reason: `http_${statusCode || "unknown"}`,
      });
      continue;
    }

    const laborHours = parseNullableNumber(store.labor_hours, 4);
    const laborCost = parseNullableNumber(store.labor_cost, 2);
    const laborPctNetSales = parseNullableNumber(store.labor_pct_net_sales, 4);
    const guestPerLaborHour = parseNullableNumber(
      store.guest_per_labor_hour,
      4,
    );
    const ordersPerLaborHour = parseNullableNumber(
      store.orders_per_labor_hour,
      4,
    );
    const noDataHint = parseBool(store.no_data);

    const isNoData =
      statusCode === "no_data" ||
      noDataHint ||
      (laborHours === null &&
        laborCost === null &&
        laborPctNetSales === null &&
        guestPerLaborHour === null &&
        ordersPerLaborHour === null);

    rows.push({
      brandKey: BRAND_KEY,
      storeKey,
      storeId: dbStoreId,
      businessDate: input.targetBusiDate,
      laborHours: laborHours ?? "0.0000",
      laborCost: laborCost ?? "0.00",
      laborPctNetSales,
      guestPerLaborHour,
      ordersPerLaborHour,
      scrapedAt: input.scrapedAt,
      noData: isNoData,
      source: input.source,
      rawPayload: parseRawPayload(store.raw_plum_dsr),
    });
  }

  return { rows, failedStores };
}

/**
 * Dry-run a Plum scrape for today's business date and yesterday, then upsert
 * only those two days. This keeps the preview/report tables fresh without
 * running the normal seven-day overnight lookback.
 */
export async function executePlumDryRun(
  runId: number,
  targetBusiDate: string,
): Promise<void> {
  const now = new Date();
  const targetDates = buildLookbackDates(targetBusiDate, 2);
  const BATCH_SIZE = 50;
  const counts = { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 };
  const failedRowsForRun: DbPlumIngestionRunFailedRow[] = [];
  const upsertedRowsForRun: DbPlumIngestionRunUpsertedRow[] = [];
  let sourceUsedForRun: "plum_pos" | "altametrics" = "plum_pos";

  try {
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion-dry-run] run=${runId} started for anchor_date=${targetBusiDate} window=${targetDates[targetDates.length - 1]}..${targetDates[0]}`,
    );

    for (const [index, busiDate] of targetDates.entries()) {
      console.log(
        `[plum-ingestion-dry-run] run=${runId} processing date ${index + 1}/${targetDates.length}: ${busiDate}`,
      );

      let payload: PlumSessionPayload | null = null;
      let payloadSource: "plum_pos" | "altametrics" = "plum_pos";
      let primaryDetail = "";
      try {
        payload = await runRustyPlumDailyFlashReport(busiDate);
      } catch (err) {
        primaryDetail = err instanceof Error ? err.message : String(err);
        console.error(
          `[plum-ingestion-dry-run] run=${runId} date=${busiDate} primary scrape failed: ${primaryDetail}`,
        );
      }

      let activeRows: BuildRowsResult = { rows: [], failedStores: [] };
      if (payload && payload.stores && payload.stores.length > 0) {
        activeRows = await buildUpsertRowsFromPayload({
          payload,
          targetBusiDate: busiDate,
          scrapedAt: now,
          source: "plum_pos",
        });
      } else if (!primaryDetail) {
        primaryDetail = "primary scrape returned 0 store rows";
      }

      if (activeRows.rows.length === 0) {
        console.warn(
          `[plum-ingestion-dry-run] run=${runId} date=${busiDate} primary source had no usable rows; trying Altametrics fallback`,
        );
        try {
          payload = await runRustyPlumAltametricsDailyFlashReport({
            busiDate,
          });
          payloadSource = "altametrics";
          activeRows = await buildUpsertRowsFromPayload({
            payload,
            targetBusiDate: busiDate,
            scrapedAt: now,
            source: "altametrics",
          });
        } catch (err) {
          const fallbackDetail =
            err instanceof Error ? err.message : String(err);
          const combined = [
            primaryDetail || "primary source failed",
            `fallback failed: ${fallbackDetail}`,
          ].join(" | ");
          throw new Error(`[${busiDate}] dry-run scrape failed: ${combined}`);
        }
      }

      if (activeRows.rows.length === 0) {
        const combined = [
          primaryDetail || "primary source failed",
          "fallback returned 0 usable rows",
        ].join(" | ");
        throw new Error(`[${busiDate}] dry-run scrape failed: ${combined}`);
      }

      counts.rowsAttempted += payload?.stores?.length ?? activeRows.rows.length;
      failedRowsForRun.push(
        ...withDateOnFailedRows(activeRows.failedStores, busiDate),
      );
      counts.rowsFailed = failedRowsForRun.length;
      await updatePlumIngestionRunProgress(runId, counts);

      for (let i = 0; i < activeRows.rows.length; i += BATCH_SIZE) {
        const batch = activeRows.rows.slice(i, i + BATCH_SIZE);
        const batchUpserted = await upsertPlumDailyStoreSales(batch);
        const inputByKey = new Map(
          batch.map((row) => [`${row.storeId}|${row.businessDate}`, row]),
        );

        for (const row of batchUpserted) {
          const inputKey = `${row.store_id}|${row.business_date}`;
          const inputRow = inputByKey.get(inputKey);
          upsertedRowsForRun.push({
            storeId: row.store_id,
            storeKey: inputRow?.storeKey ?? String(row.store_id),
            businessDate: row.business_date,
            transCount: row.trans_count,
            netSales: row.net_sales,
            grossSales: row.gross_sales,
            tax: row.tax,
            noData: row.no_data,
            source: row.source,
          });
        }

        counts.rowsUpserted += batchUpserted.length;
        await updatePlumIngestionRunProgress(runId, counts);
      }

      const laborPayload = await runRustyPlumDailyLaborReport(busiDate);
      const laborRows = await buildLaborUpsertRowsFromPayload({
        payload: laborPayload,
        targetBusiDate: busiDate,
        scrapedAt: now,
        source: "plum_pos",
      });
      counts.rowsAttempted +=
        laborPayload.stores?.length ?? laborRows.rows.length;

      if (laborRows.rows.length === 0) {
        throw new Error(
          `[${busiDate}] dry-run labor scrape returned 0 usable rows`,
        );
      }
      failedRowsForRun.push(
        ...withDateOnFailedRows(laborRows.failedStores, busiDate, "labor_"),
      );
      counts.rowsFailed = failedRowsForRun.length;

      for (let i = 0; i < laborRows.rows.length; i += BATCH_SIZE) {
        const batch = laborRows.rows.slice(i, i + BATCH_SIZE);
        const batchUpserted = await upsertPlumDailyStoreLabor(batch);
        counts.rowsUpserted += batchUpserted.length;
      }
      await updatePlumIngestionRunProgress(runId, counts);

      if (payloadSource === "altametrics") {
        sourceUsedForRun = "altametrics";
      }
    }

    counts.rowsFailed = failedRowsForRun.length;
    await markPlumIngestionRunSucceeded(runId, counts, sourceUsedForRun, {
      failedRows: failedRowsForRun,
      upsertedRows: upsertedRowsForRun,
    });
    console.log(
      `[plum-ingestion-dry-run] run=${runId} DONE attempted=${counts.rowsAttempted} upserted=${counts.rowsUpserted} failed=${counts.rowsFailed}`,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      `[plum-ingestion-dry-run] run=${runId} unexpected error: ${detail}`,
    );
    await markPlumIngestionRunFailed(runId, detail.slice(0, 2000), counts, {
      failedRows: failedRowsForRun,
      upsertedRows: upsertedRowsForRun,
    }).catch((e) =>
      console.error(
        `[plum-ingestion-dry-run] run=${runId} failed to mark failed:`,
        e,
      ),
    );
    throw err;
  }
}

/**
 * Execute a plum ingestion run end-to-end.
 * This is fire-and-forget — the caller doesn't await the result.
 */
export async function executePlumIngestion(
  runId: number,
  targetBusiDate: string,
): Promise<void> {
  const now = new Date();
  const lookbackDays = parsePositiveIntEnv(
    "PLUM_INGESTION_SALES_LOOKBACK_DAYS",
    DEFAULT_SALES_LOOKBACK_DAYS,
  );
  const targetDates = buildLookbackDates(targetBusiDate, lookbackDays);
  const BATCH_SIZE = 50;
  const counts = { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 };
  const failedRowsForRun: DbPlumIngestionRunFailedRow[] = [];
  const upsertedRowsForRun: DbPlumIngestionRunUpsertedRow[] = [];
  let sourceUsedForRun: "plum_pos" | "altametrics" = "plum_pos";

  try {
    // ── 1. Mark as running ──
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion] run=${runId} started for anchor_date=${targetBusiDate} lookback_days=${targetDates.length} window=${targetDates[targetDates.length - 1]}..${targetDates[0]}`,
    );

    for (const [index, busiDate] of targetDates.entries()) {
      console.log(
        `[plum-ingestion] run=${runId} processing date ${index + 1}/${targetDates.length}: ${busiDate}`,
      );

      // ── 2. Primary fetch: Plum weekly host-service ──
      let payload: PlumSessionPayload | null = null;
      let payloadSource: "plum_pos" | "altametrics" = "plum_pos";
      let primaryDetail = "";
      try {
        payload = await runRustyPlumDailyFlashReport(busiDate);
      } catch (err) {
        primaryDetail = err instanceof Error ? err.message : String(err);
        console.error(
          `[plum-ingestion] run=${runId} date=${busiDate} primary scrape failed: ${primaryDetail}`,
        );
      }

      let primaryRows: BuildRowsResult = { rows: [], failedStores: [] };
      if (payload && payload.stores && payload.stores.length > 0) {
        primaryRows = await buildUpsertRowsFromPayload({
          payload,
          targetBusiDate: busiDate,
          scrapedAt: now,
          source: "plum_pos",
        });
      } else if (!primaryDetail) {
        primaryDetail = "primary scrape returned 0 store rows";
      }

      let activeRows = primaryRows;
      if (activeRows.rows.length === 0) {
        console.warn(
          `[plum-ingestion] run=${runId} date=${busiDate} primary source had no usable rows; trying Altametrics fallback`,
        );
        try {
          payload = await runRustyPlumAltametricsDailyFlashReport({
            busiDate,
          });
          payloadSource = "altametrics";
          activeRows = await buildUpsertRowsFromPayload({
            payload,
            targetBusiDate: busiDate,
            scrapedAt: now,
            source: "altametrics",
          });
        } catch (err) {
          const fallbackDetail =
            err instanceof Error ? err.message : String(err);
          const combined = [
            primaryDetail || "primary source failed",
            `fallback failed: ${fallbackDetail}`,
          ].join(" | ");
          throw new Error(`[${busiDate}] scrape failed: ${combined}`);
        }
      }

      if (activeRows.rows.length === 0) {
        const combined = [
          primaryDetail || "primary source failed",
          "fallback returned 0 usable rows",
        ].join(" | ");
        throw new Error(`[${busiDate}] scrape failed: ${combined}`);
      }

      const finalStoresCount =
        payload?.stores?.length ?? activeRows.rows.length;
      counts.rowsAttempted += finalStoresCount;
      failedRowsForRun.push(
        ...withDateOnFailedRows(activeRows.failedStores, busiDate),
      );
      counts.rowsFailed = failedRowsForRun.length;
      await updatePlumIngestionRunProgress(runId, counts);

      console.log(
        `[plum-ingestion] run=${runId} date=${busiDate} source=${payloadSource} scraped=${finalStoresCount} usable=${activeRows.rows.length}`,
      );

      if (activeRows.failedStores.length > 0) {
        console.log(
          `[plum-ingestion] run=${runId} date=${busiDate} ${activeRows.failedStores.length} stores skipped: ${activeRows.failedStores
            .slice(0, 10)
            .map((row) => `${row.storeKey}:${row.reason}`)
            .join(", ")}`,
        );
      }

      // ── 5. Upsert into plum_daily_store_sales (batch of 50) ──
      for (let i = 0; i < activeRows.rows.length; i += BATCH_SIZE) {
        const batch = activeRows.rows.slice(i, i + BATCH_SIZE);
        const batchUpserted = await upsertPlumDailyStoreSales(batch);
        const inputByKey = new Map(
          batch.map((row) => [`${row.storeId}|${row.businessDate}`, row]),
        );

        for (const row of batchUpserted) {
          const inputKey = `${row.store_id}|${row.business_date}`;
          const inputRow = inputByKey.get(inputKey);
          upsertedRowsForRun.push({
            storeId: row.store_id,
            storeKey: inputRow?.storeKey ?? String(row.store_id),
            businessDate: row.business_date,
            transCount: row.trans_count,
            netSales: row.net_sales,
            grossSales: row.gross_sales,
            tax: row.tax,
            noData: row.no_data,
            source: row.source,
          });
        }

        counts.rowsUpserted += batchUpserted.length;
        await updatePlumIngestionRunProgress(runId, counts);
      }

      // ── 6. Fetch + upsert labor metrics (same store/date set) ──
      const laborPayload = await runRustyPlumDailyLaborReport(busiDate);
      const laborRows = await buildLaborUpsertRowsFromPayload({
        payload: laborPayload,
        targetBusiDate: busiDate,
        scrapedAt: now,
        source: "plum_pos",
      });
      if (laborRows.rows.length === 0) {
        throw new Error(`[${busiDate}] labor scrape returned 0 usable rows`);
      }

      if (laborRows.failedStores.length > 0) {
        failedRowsForRun.push(
          ...withDateOnFailedRows(laborRows.failedStores, busiDate, "labor_"),
        );
        counts.rowsFailed = failedRowsForRun.length;
      }

      let laborUpserted = 0;
      for (let i = 0; i < laborRows.rows.length; i += BATCH_SIZE) {
        const batch = laborRows.rows.slice(i, i + BATCH_SIZE);
        const batchUpserted = await upsertPlumDailyStoreLabor(batch);
        laborUpserted += batchUpserted.length;
      }
      await updatePlumIngestionRunProgress(runId, counts);

      if (payloadSource === "altametrics") {
        sourceUsedForRun = "altametrics";
      }

      console.log(
        `[plum-ingestion] run=${runId} date=${busiDate} labor upserted=${laborUpserted} attempted=${laborRows.rows.length} failed=${laborRows.failedStores.length}`,
      );
    }

    // ── 7. Mark as succeeded ──
    await markPlumIngestionRunSucceeded(runId, counts, sourceUsedForRun, {
      failedRows: failedRowsForRun,
      upsertedRows: upsertedRowsForRun,
    });
    console.log(
      `[plum-ingestion] run=${runId} DONE — attempted=${counts.rowsAttempted} upserted=${counts.rowsUpserted} failed=${counts.rowsFailed}`,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[plum-ingestion] run=${runId} unexpected error: ${detail}`);
    await markPlumIngestionRunFailed(runId, detail.slice(0, 2000), counts, {
      failedRows: failedRowsForRun,
      upsertedRows: upsertedRowsForRun,
    }).catch((e) =>
      console.error(`[plum-ingestion] run=${runId} failed to mark failed:`, e),
    );
    await sendRustyFailureAlert({
      source: "plum_ingestion_run_failed",
      summary: "Sales/labor ingestion run failed unexpectedly",
      detail,
      metadata: {
        runId,
        targetBusiDate,
        rowsAttempted: counts.rowsAttempted,
        rowsUpserted: counts.rowsUpserted,
        rowsFailed: counts.rowsFailed,
      },
      dedupeKey: `plum_ingestion_run_failed:${runId}:${targetBusiDate}`,
    });
  }
}
