import { saveMooyahRevenueCenters } from "./mooyahRevenueCenters.service";
import { pool } from "../../config/db";
import {
  type DbPlumIngestionRunFailedRow,
  type DbPlumIngestionRunUpsertedRow,
  listEnabledPlumIngestionStores,
  resolveDiscoveredMooyahStores,
  type DbPlumIngestionStoreConfig,
  markPlumIngestionRunRunning,
  updatePlumIngestionRunProgress,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import {
  runDunnPlumDailySalesReport,
  runMooyahPlumDailySalesReport,
  type PlumStoreNetSales,
  type PlumSessionPayload,
  type PlumReportOptions,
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

/** The scheduler and scoped historical imports validate the same store, site, date and cash measures. */
export function validatePlumSalesRows(input: {
  brandKey: WindowBrand;
  payload: PlumSessionPayload;
  expectedByKey: ReadonlyMap<string, { store_id: number }>;
  expectedStoreKeys: string[];
  allowedMooyahSites: ReadonlyMap<string, Set<string>>;
  windowDates: string[];
  failures: Map<string, DbPlumIngestionRunFailedRow>;
}) {
  const {
    brandKey,
    payload,
    expectedByKey,
    expectedStoreKeys,
    allowedMooyahSites,
    windowDates,
    failures,
  } = input;
  const scrapedAt =
    brandKey === "mooyah" ? new Date(payload.generatedAt) : new Date();
  if (!Number.isFinite(scrapedAt.getTime()))
    throw new Error("Invalid sales report generation timestamp");
  const allowedDates = new Set(windowDates);
  const rowsByStoreDate = new Map<string, PlumSalesRow>();

  const seenMooyahDays = new Set<string>();
  for (const store of payload.stores) {
    const storeKey =
      brandKey === "mooyah"
        ? store.store_id.replace(/^0+(?=\d)/, "")
        : normalizeStoreKey(store.store_id);
    const businessDate = String(store.busiDate ?? "").slice(0, 10);
    if (brandKey === "mooyah") {
      const key = `${storeKey}|${businessDate}`;
      if (seenMooyahDays.has(key)) {
        rowsByStoreDate.delete(key);
        addFailure(failures, storeKey, `${businessDate}:duplicate_sales_row`);
        continue;
      }
      seenMooyahDays.add(key);
      if (
        !allowedMooyahSites.get(storeKey)?.has(store.ssPK) ||
        !allowedDates.has(businessDate)
      ) {
        addFailure(
          failures,
          storeKey,
          `${businessDate}:unexpected_store_site_or_date`,
        );
        continue;
      }
    }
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

  return { rows: [...rowsByStoreDate.values()], allowedDates };
}

export async function ingestPlumSalesWindow(input: {
  brandKey: WindowBrand;
  runId: number;
  targetBusiDate: string;
  windowDates: string[];
  dryRun?: boolean;
  audit: ReturnType<typeof createSalesWindowAudit>;
  nativeHourly?: {
    capture: (payload: PlumSessionPayload) => Promise<void>;
  };
}) {
  const { brandKey, runId, targetBusiDate, windowDates, dryRun } = input;
  const { failures, counts, upsertedRows } = input.audit;
  const windowStart = windowDates[0] ?? targetBusiDate;
  const options: PlumReportOptions = {
    lookbackDays: windowDates.length,
    queuePriority: dryRun ? "dry_run" : "production",
    hourlyAllStores: Boolean(input.nativeHourly),
  };
  let payload: PlumSessionPayload;
  let expectedStores: DbPlumIngestionStoreConfig[];
  let expectedStoreKeys: string[];
  let expectedStoreNumbers: number[];
  const allowedMooyahSites = new Map<string, Set<string>>();
  if (brandKey === "mooyah") {
    payload = await runMooyahPlumDailySalesReport(
      targetBusiDate,
      undefined,
      options,
    );
    if (
      payload.reportType !== "mooyah_daily_sales" ||
      payload.stores.some((row) => row.org !== "mooyah")
    ) {
      throw new Error(
        "MOOYAH sales response did not match the requested brand and report",
      );
    }
    const discovered = payload.discoveredStores ?? [];
    expectedStoreKeys = discovered.map((store) => store.storeKey);
    expectedStoreNumbers = expectedStoreKeys.map(Number);
    for (const failed of payload.failedStores ?? []) {
      addFailure(failures, failed.storeKey, failed.reason);
    }
    if (!expectedStoreKeys.length)
      throw new Error("MOOYAH live discovery returned no restaurants");
    const reportedKeys = new Set(payload.expectedStoreKeys ?? []);
    if (
      reportedKeys.size !== expectedStoreKeys.length ||
      expectedStoreKeys.some((key) => !reportedKeys.has(key))
    ) {
      throw new Error(
        "MOOYAH report coverage does not match its live restaurant roster",
      );
    }

    counts.rowsAttempted = discovered.length * windowDates.length;
    await updatePlumIngestionRunProgress(runId, counts, true);
    const resolved = await resolveDiscoveredMooyahStores(runId, discovered);
    if (input.nativeHourly) await input.nativeHourly.capture(payload);
    const rosterLabels = discovered.flatMap((store) =>
      store.franchisees?.length
        ? [{ store_key: store.storeKey, groups: store.franchisees }]
        : [],
    );
    if (rosterLabels.length) {
      await pool.query(
        `INSERT INTO public.mooyah_plum_franchisees(store_key,groups,observed_at)
         SELECT r.store_key,r.groups,$2::timestamptz
         FROM jsonb_to_recordset($1) r(store_key text,groups jsonb)
         WHERE EXISTS (SELECT 1 FROM public.plum_ingestion_runs WHERE id=$3 AND brand_key='mooyah' AND status='running' AND finished_at IS NULL FOR SHARE)
         ON CONFLICT (store_key) DO UPDATE SET groups=EXCLUDED.groups, observed_at=EXCLUDED.observed_at
         WHERE EXCLUDED.observed_at >= mooyah_plum_franchisees.observed_at`,
        [JSON.stringify(rosterLabels), payload.generatedAt, runId],
      );
    }
    const resolvedByKey = new Map<string, DbPlumIngestionStoreConfig[]>();
    for (const store of resolved) {
      const matches = resolvedByKey.get(store.store_key) ?? [];
      matches.push(store);
      resolvedByKey.set(store.store_key, matches);
    }
    expectedStores = [];
    for (const store of discovered) {
      allowedMooyahSites.set(store.storeKey, new Set(store.siteIds));
      const matches = resolvedByKey.get(store.storeKey);
      if (matches?.length === 1) expectedStores.push(matches[0]);
      else
        addFailure(
          failures,
          store.storeKey,
          matches?.length
            ? "ambiguous_canonical_store"
            : "unresolved_canonical_store",
        );
    }
  } else {
    expectedStores = await listEnabledPlumIngestionStores(brandKey);
    if (!expectedStores.length)
      throw new Error("Dunn Plum ingestion store checklist is empty");
    expectedStoreKeys = [
      ...new Set(
        expectedStores.map((store) => normalizeStoreKey(store.store_key)),
      ),
    ];
    counts.rowsAttempted = expectedStores.length * windowDates.length;
    await markPlumIngestionRunRunning(runId);
    await updatePlumIngestionRunProgress(runId, counts);
    expectedStoreNumbers = expectedStoreKeys
      .map((key) => Number.parseInt(key, 10))
      .filter((n) => Number.isFinite(n) && n > 0);
    payload = await runDunnPlumDailySalesReport(
      targetBusiDate,
      expectedStoreNumbers,
      options,
    );
    for (const failed of payload.failedStores ?? [])
      addFailure(failures, normalizeStoreKey(failed.storeKey), failed.reason);
  }
  const expectedByKey = new Map(
    expectedStores.map((store) => [normalizeStoreKey(store.store_key), store]),
  );
  const { rows, allowedDates } = validatePlumSalesRows({
    brandKey,
    payload,
    expectedByKey,
    expectedStoreKeys,
    allowedMooyahSites,
    windowDates,
    failures,
  });
  if (brandKey === "mooyah") {
    try {
      await saveMooyahRevenueCenters(runId, payload, rows);
    } catch {
      addFailure(
        failures,
        "Revenue centers",
        "Could not save the Plum revenue-center breakdown.",
      );
    }
  }
  counts.rowsFailed = Math.max(0, counts.rowsAttempted - rows.length);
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
