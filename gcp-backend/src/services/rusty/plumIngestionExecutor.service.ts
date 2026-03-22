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
 *   6. Mark run as "succeeded" (or "failed")
 */

import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  lookupStoreIdsByKey,
  markPlumIngestionRunFailed,
  markPlumIngestionRunRunning,
  markPlumIngestionRunSucceeded,
  updatePlumIngestionRunProgress,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  runRustyPlumDailyFlashReport,
  type PlumSessionPayload,
} from "../plum/rustyPlumProxy.service";
import { runRustyPlumAltametricsDailyFlashReport } from "../plum/rustyPlumAltametricsIngestionTest.service";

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

    // ── 6. Mark as succeeded ──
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
  }
}
