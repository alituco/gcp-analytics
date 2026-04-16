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
 * Execute a plum ingestion run end-to-end.
 * This is fire-and-forget — the caller doesn't await the result.
 */
export async function executePlumIngestion(
  runId: number,
  targetBusiDate: string,
): Promise<void> {
  const now = new Date();
  const counts = { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 };
  let failedRowsForRun: DbPlumIngestionRunFailedRow[] = [];
  const upsertedRowsForRun: DbPlumIngestionRunUpsertedRow[] = [];

  try {
    // ── 1. Mark as running ──
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion] run=${runId} started for date=${targetBusiDate}`,
    );

    // ── 2. Primary fetch: Plum weekly host-service ──
    let payload: PlumSessionPayload | null = null;
    let payloadSource: "plum_pos" | "altametrics" = "plum_pos";
    let primaryDetail = "";
    try {
      payload = await runRustyPlumDailyFlashReport(targetBusiDate);
    } catch (err) {
      primaryDetail = err instanceof Error ? err.message : String(err);
      console.error(
        `[plum-ingestion] run=${runId} primary scrape failed: ${primaryDetail}`,
      );
    }

    let primaryRows: BuildRowsResult = { rows: [], failedStores: [] };
    if (payload && payload.stores && payload.stores.length > 0) {
      primaryRows = await buildUpsertRowsFromPayload({
        payload,
        targetBusiDate,
        scrapedAt: now,
        source: "plum_pos",
      });
    } else if (!primaryDetail) {
      primaryDetail = "primary scrape returned 0 store rows";
    }

    let activeRows = primaryRows;
    if (activeRows.rows.length === 0) {
      console.warn(
        `[plum-ingestion] run=${runId} primary source had no usable rows; trying Altametrics fallback`,
      );
      try {
        payload = await runRustyPlumAltametricsDailyFlashReport({
          busiDate: targetBusiDate,
        });
        payloadSource = "altametrics";
        activeRows = await buildUpsertRowsFromPayload({
          payload,
          targetBusiDate,
          scrapedAt: now,
          source: "altametrics",
        });
      } catch (err) {
        const fallbackDetail = err instanceof Error ? err.message : String(err);
        const combined = [
          primaryDetail || "primary source failed",
          `fallback failed: ${fallbackDetail}`,
        ].join(" | ");
        await markPlumIngestionRunFailed(
          runId,
          `Scrape failed: ${combined}`.slice(0, 2000),
        );
        await sendRustyFailureAlert({
          source: "plum_ingestion_run_failed",
          summary: "Sales/labor ingestion failed (primary + fallback scrape)",
          detail: combined,
          metadata: { runId, targetBusiDate },
          dedupeKey: `plum_ingestion_run_failed:${runId}:${targetBusiDate}`,
        });
        return;
      }
    }

    if (activeRows.rows.length === 0) {
      const combined = [
        primaryDetail || "primary source failed",
        "fallback returned 0 usable rows",
      ].join(" | ");
      await markPlumIngestionRunFailed(
        runId,
        `Scrape failed: ${combined}`.slice(0, 2000),
      );
      await sendRustyFailureAlert({
        source: "plum_ingestion_run_failed",
        summary: "Sales/labor ingestion failed (no usable rows)",
        detail: combined,
        metadata: { runId, targetBusiDate },
        dedupeKey: `plum_ingestion_run_failed:${runId}:${targetBusiDate}`,
      });
      return;
    }

    const finalStoresCount = payload?.stores?.length ?? activeRows.rows.length;
    counts.rowsAttempted = finalStoresCount;
    counts.rowsFailed = activeRows.failedStores.length;
    failedRowsForRun = activeRows.failedStores;
    console.log(
      `[plum-ingestion] run=${runId} source=${payloadSource} scraped=${finalStoresCount} usable=${activeRows.rows.length}`,
    );

    if (activeRows.failedStores.length > 0) {
      console.log(
        `[plum-ingestion] run=${runId} ${activeRows.failedStores.length} stores skipped: ${activeRows.failedStores
          .slice(0, 10)
          .map((row) => `${row.storeKey}:${row.reason}`)
          .join(", ")}`,
      );
    }

    // ── 5. Upsert into plum_daily_store_sales (batch of 50) ──
    const BATCH_SIZE = 50;
    let totalUpserted = 0;

    for (let i = 0; i < activeRows.rows.length; i += BATCH_SIZE) {
      const batch = activeRows.rows.slice(i, i + BATCH_SIZE);
      const batchUpserted = await upsertPlumDailyStoreSales(batch);
      totalUpserted += batchUpserted.length;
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

      // Update progress in DB so the frontend can poll
      counts.rowsUpserted = totalUpserted;
      await updatePlumIngestionRunProgress(runId, counts);
    }

    counts.rowsUpserted = totalUpserted;

    // ── 6. Fetch + upsert labor metrics (same store/date set) ──
    const laborPayload = await runRustyPlumDailyLaborReport(targetBusiDate);
    const laborRows = await buildLaborUpsertRowsFromPayload({
      payload: laborPayload,
      targetBusiDate,
      scrapedAt: now,
      source: "plum_pos",
    });
    if (laborRows.rows.length === 0) {
      throw new Error("labor scrape returned 0 usable rows");
    }

    if (laborRows.failedStores.length > 0) {
      failedRowsForRun.push(
        ...laborRows.failedStores.map((row) => ({
          storeKey: row.storeKey,
          reason: `labor_${row.reason}`,
        })),
      );
      counts.rowsFailed = failedRowsForRun.length;
    }

    let laborUpserted = 0;
    for (let i = 0; i < laborRows.rows.length; i += BATCH_SIZE) {
      const batch = laborRows.rows.slice(i, i + BATCH_SIZE);
      const batchUpserted = await upsertPlumDailyStoreLabor(batch);
      laborUpserted += batchUpserted.length;
    }
    console.log(
      `[plum-ingestion] run=${runId} labor upserted=${laborUpserted} attempted=${laborRows.rows.length} failed=${laborRows.failedStores.length}`,
    );

    // ── 7. Mark as succeeded ──
    await markPlumIngestionRunSucceeded(runId, counts, payloadSource, {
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
