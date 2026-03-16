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

const BRAND_KEY = "rusty_taco";

type StoreUpsertRow = {
  brandKey: string;
  storeId: number;
  businessDate: string;
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  scrapedAt: Date;
  noData: boolean;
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

  try {
    // ── 1. Mark as running ──
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion] run=${runId} started for date=${targetBusiDate}`,
    );

    // ── 2. Call the Python host-service (handles 401 retry + Selenium) ──
    let payload: PlumSessionPayload;
    try {
      payload = await runRustyPlumDailyFlashReport(targetBusiDate);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[plum-ingestion] run=${runId} scrape failed: ${detail}`);
      await markPlumIngestionRunFailed(runId, `Scrape failed: ${detail}`);
      return;
    }

    const stores = payload.stores;
    if (!stores || stores.length === 0) {
      await markPlumIngestionRunFailed(runId, "Scrape returned 0 store rows", {
        rowsAttempted: 0,
        rowsUpserted: 0,
        rowsFailed: 0,
      });
      return;
    }

    counts.rowsAttempted = stores.length;
    console.log(
      `[plum-ingestion] run=${runId} scraped ${stores.length} store rows`,
    );

    // ── 3. Look up store_key → stores.id ──
    const storeKeys = [
      ...new Set(stores.map((s) => s.store_id).filter(Boolean)),
    ];
    const storeKeyToDbId = await lookupStoreIdsByKey(BRAND_KEY, storeKeys);

    // ── 4. Build upsert rows ──
    const upsertRows: StoreUpsertRow[] = [];
    const failedStores: string[] = [];

    for (const store of stores) {
      const statusCode = String(store.status_code || "").trim();
      const storeKey = store.store_id;
      const dbStoreId = storeKeyToDbId.get(storeKey);

      if (!dbStoreId) {
        // Store not in our DB — skip
        failedStores.push(`${storeKey}:no_db_store`);
        continue;
      }

      if (statusCode === "401") {
        failedStores.push(`${storeKey}:auth_401`);
        continue;
      }

      if (statusCode !== "200") {
        failedStores.push(`${storeKey}:http_${statusCode}`);
        continue;
      }

      const netSales = parseMoney(store.net_sales);
      const grossSales = parseMoney(store.gross_sales);

      // The host-service CSV doesn't include tax/transCount separately.
      // They come as 0 — that's fine for now, the main value is net_sales/gross_sales.
      const isNoData = netSales === "0.00" && grossSales === "0.00";

      upsertRows.push({
        brandKey: BRAND_KEY,
        storeId: dbStoreId,
        businessDate: targetBusiDate,
        transCount: 0,
        netSales,
        grossSales,
        tax: "0.00",
        scrapedAt: now,
        noData: isNoData,
      });
    }

    counts.rowsFailed = failedStores.length;

    if (failedStores.length > 0) {
      console.log(
        `[plum-ingestion] run=${runId} ${failedStores.length} stores skipped: ${failedStores.slice(0, 10).join(", ")}`,
      );
    }

    // ── 5. Upsert into plum_daily_store_sales (batch of 50) ──
    const BATCH_SIZE = 50;
    let totalUpserted = 0;

    for (let i = 0; i < upsertRows.length; i += BATCH_SIZE) {
      const batch = upsertRows.slice(i, i + BATCH_SIZE);
      const batchUpserted = await upsertPlumDailyStoreSales(batch);
      totalUpserted += batchUpserted;

      // Update progress in DB so the frontend can poll
      counts.rowsUpserted = totalUpserted;
      await updatePlumIngestionRunProgress(runId, counts);
    }

    counts.rowsUpserted = totalUpserted;

    // ── 6. Mark as succeeded ──
    await markPlumIngestionRunSucceeded(runId, counts);
    console.log(
      `[plum-ingestion] run=${runId} DONE — attempted=${counts.rowsAttempted} upserted=${counts.rowsUpserted} failed=${counts.rowsFailed}`,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[plum-ingestion] run=${runId} unexpected error: ${detail}`);
    await markPlumIngestionRunFailed(
      runId,
      detail.slice(0, 2000),
      counts,
    ).catch((e) =>
      console.error(`[plum-ingestion] run=${runId} failed to mark failed:`, e),
    );
  }
}
