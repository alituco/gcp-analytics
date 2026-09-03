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
  markPlumIngestionRunPartial,
  markPlumIngestionRunRunning,
  markPlumIngestionRunSucceeded,
  updatePlumIngestionRunProgress,
  getPlumDailySalesForDates,
  type DbPlumDailySalesRow,
  insertPlumIngestionAltametricsResponse,
  recordClosedStoreSalesAnomalies,
  upsertPlumDailyStoreLabor,
  upsertPlumDailyStoreSales,
} from "../../repositories/plumIngestion.repo";
import { upsertMetricIngestionObservation } from "../../repositories/metricQuality.repo";
import type { MetricIngestionOutcome } from "../dataQuality/metricReliability.types";
import {
  failRunningPosIngestionRunSteps,
  resolvePosStoreRoutesForDate,
  upsertPosIngestionRunStep,
} from "../../repositories/toastIngestion.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";
import {
  formatPlumError,
  runRustyPlumDailyFlashReport,
  runRustyPlumDailyLaborReport,
  type PlumSessionPayload,
} from "../plum/rustyPlumProxy.service";
import { runRustyPlumAltametricsDailyFlashReport } from "../plum/rustyPlumAltametricsIngestionTest.service";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";
import { getActiveRustyPlumStoreIds } from "./rustyPlumSettings.service";
import {
  ingestToastStoreDates,
  type ToastStoreDateRoute,
} from "../toast/toastIngestion.service";

const BRAND_KEY = "rusty_taco";
const DEFAULT_SALES_LOOKBACK_DAYS = 7;
const DEFAULT_DRY_RUN_TIMEOUT_MS = 30 * 60 * 1000;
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

type DryRunOptions = {
  alertRecipients?: string[];
  suppressAlerts?: boolean;
};

type DateSourceRoutes = {
  plumStoreIds: number[];
  toastRoutes: ToastStoreDateRoute[];
};

class PlumDryRunTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlumDryRunTimeoutError";
  }
}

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

function dryRunTimeoutMs(): number {
  return parsePositiveIntEnv(
    "PLUM_DRY_RUN_TIMEOUT_MS",
    DEFAULT_DRY_RUN_TIMEOUT_MS,
  );
}

function assertDryRunDeadline(deadlineAtMs: number, context: string): void {
  if (Date.now() < deadlineAtMs) return;
  throw new PlumDryRunTimeoutError(
    `dry run exceeded ${Math.round(dryRunTimeoutMs() / 60_000)} minute timeout during ${context}`,
  );
}

function remainingDryRunMs(deadlineAtMs: number, context: string): number {
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) {
    throw new PlumDryRunTimeoutError(
      `dry run exceeded ${Math.round(dryRunTimeoutMs() / 60_000)} minute timeout before ${context}`,
    );
  }
  return Math.max(1_000, Math.floor(remaining));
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

async function persistAltametricsResponseForRun(input: {
  runId: number;
  businessDate: string;
  payload: PlumSessionPayload | null;
}): Promise<void> {
  const response = input.payload?.altametricsResponse;
  if (!response) return;
  await insertPlumIngestionAltametricsResponse({
    runId: input.runId,
    brandKey: BRAND_KEY,
    businessDate: input.businessDate,
    requestUrl: response.finalUrl || response.requestUrl,
    httpStatus: response.httpStatus,
    responseBody: response.responseBody,
    parsedStoreCount: response.parsedStoreCount,
    filteredStoreCount: response.filteredStoreCount,
    totalMeta: response.totalMeta,
  });
}

async function recordClosedStoreSalesFlags(input: {
  runId: number;
  businessDate: string;
  rows: StoreUpsertRow[];
  activeReportStoreIds: number[];
}): Promise<void> {
  try {
    const anomalies = await recordClosedStoreSalesAnomalies(
      input.rows.map((row) => ({
        brandKey: row.brandKey,
        runId: input.runId,
        storeId: row.storeId,
        storeKey: row.storeKey,
        businessDate: row.businessDate,
        transCount: row.transCount,
        netSales: row.netSales,
        grossSales: row.grossSales,
        tax: row.tax,
        noData: row.noData,
        source: row.source,
      })),
      input.activeReportStoreIds,
    );
    if (anomalies.length > 0) {
      console.warn(
        `[plum-ingestion] run=${input.runId} date=${input.businessDate} closed-store sales flags=${anomalies.length}`,
      );
    }
  } catch (err) {
    console.error(
      `[plum-ingestion] run=${input.runId} date=${input.businessDate} failed to record closed-store sales flags:`,
      err,
    );
  }
}

function filterRowsResultToReportStores<T extends { storeKey: string }>(
  result: { rows: T[]; failedStores: DbPlumIngestionRunFailedRow[] },
  activeReportStoreIds: number[],
): { rows: T[]; failedStores: DbPlumIngestionRunFailedRow[] } {
  const activeStoreIds = new Set(
    activeReportStoreIds
      .filter((storeId) => Number.isFinite(storeId) && storeId > 0)
      .map((storeId) => Math.trunc(storeId)),
  );
  if (activeStoreIds.size === 0) return result;

  return {
    rows: result.rows.filter((row) => {
      const storeId = normalizeStoreIdNum(row.storeKey);
      return storeId !== null && activeStoreIds.has(storeId);
    }),
    failedStores: result.failedStores.filter((row) => {
      const storeId = normalizeStoreIdNum(row.storeKey);
      return storeId === null || activeStoreIds.has(storeId);
    }),
  };
}

function normalizeStoreIdNum(
  raw: string | number | null | undefined,
): number | null {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const normalized = text.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function resolveDateSourceRoutes(input: {
  activeReportStoreIds: number[];
  businessDate: string;
}): Promise<DateSourceRoutes> {
  const routes = await resolvePosStoreRoutesForDate({
    brandKey: BRAND_KEY,
    storeKeyNumbers: input.activeReportStoreIds,
    businessDate: input.businessDate,
  });
  const toastRoutes = routes
    .filter((route) => route.source_system === "toast_pos")
    .map((route) => ({ businessDate: input.businessDate, route }));
  const toastStoreIds = new Set(
    toastRoutes
      .map((entry) => normalizeStoreIdNum(entry.route.store_key))
      .filter((storeId): storeId is number => storeId !== null),
  );
  return {
    plumStoreIds: input.activeReportStoreIds.filter(
      (storeId) => !toastStoreIds.has(storeId),
    ),
    toastRoutes,
  };
}

async function markSourceStep(input: {
  runId: number;
  businessDate: string;
  sourceSystem: "plum_pos" | "altametrics" | "toast_pos";
  metricType: "sales" | "labor";
  status: "pending" | "running" | "succeeded" | "skipped" | "failed";
  rowsAttempted?: number;
  rowsUpserted?: number;
  rowsFailed?: number;
  errorText?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const finished = ["succeeded", "skipped", "failed"].includes(input.status);
  await upsertPosIngestionRunStep({
    ...input,
    startedAt: input.status === "running" ? new Date() : undefined,
    finishedAt: finished ? new Date() : undefined,
  });
}

function parseMoneyNumber(raw: string | null | undefined): number {
  const n = Number(
    String(raw ?? "")
      .replace(/[,$]/g, "")
      .trim(),
  );
  return Number.isFinite(n) ? n : 0;
}

type BuildRowsResult = {
  rows: StoreUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
};

type BuildLaborRowsResult = {
  rows: StoreLaborUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
};

type LaborObservationCandidate = {
  storeKey: string;
  storeId: number;
  businessDate: string;
  outcome: MetricIngestionOutcome;
  recordsReceived: number;
  recordsUpserted: number;
  errorCode: string | null;
  errorDetail: string | null;
  noData: boolean | null;
};

type ObservationWriteFailure = {
  storeKey: string;
  businessDate: string;
  detail: string;
};

function buildLaborObservationCandidates(input: {
  expectedStores: Array<{ storeKey: string; storeId: number }>;
  businessDate: string;
  rows: StoreLaborUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
  upsertedStoreIds: Set<number>;
  sourceFailure?: string | null;
}): LaborObservationCandidate[] {
  const rowsByStoreKey = new Map(
    input.rows.map((row) => [normalizeStoreKey(row.storeKey), row]),
  );
  const failureByStoreKey = new Map<string, string>();
  for (const failure of input.failedStores) {
    const storeKey = normalizeStoreKey(failure.storeKey);
    if (storeKey && !failureByStoreKey.has(storeKey)) {
      failureByStoreKey.set(storeKey, failure.reason);
    }
  }

  return input.expectedStores.map((store) => {
    const row = rowsByStoreKey.get(normalizeStoreKey(store.storeKey));
    const sourceError =
      input.sourceFailure ??
      failureByStoreKey.get(normalizeStoreKey(store.storeKey)) ??
      null;
    const upserted = row ? input.upsertedStoreIds.has(row.storeId) : false;

    if (row && upserted && !sourceError) {
      return {
        storeKey: store.storeKey,
        storeId: store.storeId,
        businessDate: input.businessDate,
        outcome: row.noData ? "source_no_data" : "success_data",
        recordsReceived: 1,
        recordsUpserted: 1,
        errorCode: null,
        errorDetail: null,
        noData: row.noData,
      };
    }

    const errorDetail =
      sourceError ?? (row ? "fact_upsert_missing" : "missing_store_row");
    return {
      storeKey: store.storeKey,
      storeId: store.storeId,
      businessDate: input.businessDate,
      outcome: "failed",
      recordsReceived: row ? 1 : 0,
      recordsUpserted: upserted ? 1 : 0,
      errorCode: errorDetail.slice(0, 120),
      errorDetail,
      noData: row?.noData ?? null,
    };
  });
}

async function resolveRustyLaborObservationStores(input: {
  storeIdNums: number[];
  rows?: StoreLaborUpsertRow[];
  runId: number;
  businessDate: string;
}): Promise<{
  stores: Array<{ storeKey: string; storeId: number }>;
  failures: ObservationWriteFailure[];
}> {
  const rowsByStoreKey = new Map(
    (input.rows ?? []).map((row) => [normalizeStoreKey(row.storeKey), row]),
  );
  const storeKeys = input.storeIdNums.map((value) => String(value));
  let resolved = new Map<string, number>();
  try {
    resolved = await lookupStoreIdsByKey(BRAND_KEY, storeKeys);
  } catch (error) {
    console.error(
      `[metric-observation] brand=${BRAND_KEY} run=${input.runId} date=${input.businessDate} failed to resolve store ids: ${formatPlumError(error)}`,
    );
  }

  const stores: Array<{ storeKey: string; storeId: number }> = [];
  const failures: ObservationWriteFailure[] = [];
  for (const storeKey of storeKeys) {
    const normalized = normalizeStoreKey(storeKey);
    const storeId =
      resolved.get(normalized) ?? rowsByStoreKey.get(normalized)?.storeId;
    if (storeId) {
      stores.push({ storeKey: normalized, storeId });
      continue;
    }
    failures.push({
      storeKey: normalized,
      businessDate: input.businessDate,
      detail: "database store id could not be resolved for labor observation",
    });
    console.error(
      `[metric-observation] brand=${BRAND_KEY} run=${input.runId} store=${normalized} date=${input.businessDate} database store id could not be resolved`,
    );
  }
  return { stores, failures };
}

async function persistRustyLaborObservations(input: {
  runId: number;
  sourceRunType: "rusty_plum_ingestion";
  attemptedAt: Date;
  completedAt: Date;
  candidates: LaborObservationCandidate[];
}): Promise<ObservationWriteFailure[]> {
  const failures: ObservationWriteFailure[] = [];
  const concurrency = 10;
  for (let index = 0; index < input.candidates.length; index += concurrency) {
    const batch = input.candidates.slice(index, index + concurrency);
    await Promise.all(
      batch.map(async (candidate) => {
        try {
          await upsertMetricIngestionObservation({
            observationKey: [
              "plum_labor",
              BRAND_KEY,
              input.sourceRunType,
              input.runId,
              candidate.storeId,
              candidate.businessDate,
            ].join(":"),
            brandKey: BRAND_KEY,
            storeId: candidate.storeId,
            metricType: "labor",
            sourceSystem: "plum_pos",
            requestedStartDate: candidate.businessDate,
            requestedEndDate: candidate.businessDate,
            outcome: candidate.outcome,
            recordsReceived: candidate.recordsReceived,
            recordsUpserted: candidate.recordsUpserted,
            httpStatus:
              candidate.outcome === "success_data" ||
              candidate.outcome === "source_no_data"
                ? 200
                : null,
            sourceRunType: input.sourceRunType,
            sourceRunId: input.runId,
            errorCode: candidate.errorCode,
            errorDetail: candidate.errorDetail,
            attemptedAt: input.attemptedAt,
            completedAt: input.completedAt,
            metadata: {
              storeKey: candidate.storeKey,
              noData: candidate.noData,
            },
          });
        } catch (error) {
          const detail = formatPlumError(error);
          failures.push({
            storeKey: candidate.storeKey,
            businessDate: candidate.businessDate,
            detail,
          });
          console.error(
            `[metric-observation] brand=${BRAND_KEY} run=${input.runId} store=${candidate.storeKey} date=${candidate.businessDate} write failed: ${detail}`,
          );
        }
      }),
    );
  }
  return failures;
}

async function recordRustyLaborObservations(input: {
  runId: number;
  sourceRunType: "rusty_plum_ingestion";
  attemptedAt: Date;
  storeIdNums: number[];
  businessDate: string;
  rows: StoreLaborUpsertRow[];
  failedStores: DbPlumIngestionRunFailedRow[];
  upsertedStoreIds: Set<number>;
  sourceFailure?: string | null;
}): Promise<ObservationWriteFailure[]> {
  const resolvedStores = await resolveRustyLaborObservationStores({
    storeIdNums: input.storeIdNums,
    rows: input.rows,
    runId: input.runId,
    businessDate: input.businessDate,
  });
  const writeFailures = await persistRustyLaborObservations({
    runId: input.runId,
    sourceRunType: input.sourceRunType,
    attemptedAt: input.attemptedAt,
    completedAt: new Date(),
    candidates: buildLaborObservationCandidates({
      expectedStores: resolvedStores.stores,
      businessDate: input.businessDate,
      rows: input.rows,
      failedStores: input.failedStores,
      upsertedStoreIds: input.upsertedStoreIds,
      sourceFailure: input.sourceFailure,
    }),
  });
  return [...resolvedStores.failures, ...writeFailures];
}

export const rustyPlumIngestionObservationTestUtils = {
  buildLaborObservationCandidates,
};

type NoSalesValidationRow = {
  storeId: number;
  storeName: string;
  reason: "missing_row" | "marked_no_data" | "zero_or_negative_net_sales";
  netSales: string | null;
};

function findNoSalesStores(input: {
  selectedStoreIds: number[];
  salesRows: DbPlumDailySalesRow[];
  storeNamesById: Map<number, string>;
}): NoSalesValidationRow[] {
  const salesByStoreIdNum = new Map<number, DbPlumDailySalesRow>();
  for (const row of input.salesRows) {
    const storeIdNum = normalizeStoreIdNum(row.store_key);
    if (storeIdNum === null) continue;
    salesByStoreIdNum.set(storeIdNum, row);
  }

  const out: NoSalesValidationRow[] = [];
  for (const storeId of input.selectedStoreIds) {
    const row = salesByStoreIdNum.get(storeId);
    const storeName = input.storeNamesById.get(storeId) ?? `Store ${storeId}`;
    if (!row) {
      out.push({
        storeId,
        storeName,
        reason: "missing_row",
        netSales: null,
      });
      continue;
    }
    if (row.no_data) {
      out.push({
        storeId,
        storeName,
        reason: "marked_no_data",
        netSales: row.net_sales,
      });
      continue;
    }
    if (parseMoneyNumber(row.net_sales) <= 0) {
      out.push({
        storeId,
        storeName,
        reason: "zero_or_negative_net_sales",
        netSales: row.net_sales,
      });
    }
  }
  return out;
}

async function alertSelectedStoreNoSales(input: {
  runId: number;
  targetBusiDate: string;
  recipients?: string[];
}): Promise<void> {
  const [selectedStoreIds, storeMetadata] = await Promise.all([
    getActiveRustyPlumStoreIds(),
    getBrandStoreMetadata(BRAND_KEY),
  ]);
  if (selectedStoreIds.length === 0) return;

  const storeNamesById = new Map<number, string>();
  for (const store of storeMetadata) {
    const storeId = normalizeStoreIdNum(store.store_key);
    if (storeId === null) continue;
    storeNamesById.set(storeId, store.display_name || `Store ${storeId}`);
  }

  const salesRows = await getPlumDailySalesForDates(
    BRAND_KEY,
    input.targetBusiDate,
    input.targetBusiDate,
    selectedStoreIds,
  );
  const noSalesStores = findNoSalesStores({
    selectedStoreIds,
    salesRows,
    storeNamesById,
  });
  if (noSalesStores.length === 0) return;

  const detailLines = noSalesStores.map((store) => {
    const salesText =
      store.netSales === null ? "no row" : `net_sales=${store.netSales}`;
    return `- ${store.storeName} (${store.storeId}): ${store.reason}; ${salesText}`;
  });

  await sendRustyFailureAlert({
    source: "plum_dry_run_validation",
    summary: `${noSalesStores.length} selected store(s) have no sales for ${input.targetBusiDate}`,
    detail: [
      "The dry run completed, but at least one store from the Rusty Plum Daily Sales report checklist has no sales for the dry-run business date.",
      "",
      ...detailLines,
    ].join("\n"),
    metadata: {
      runId: input.runId,
      targetDate: input.targetBusiDate,
      selectedStoreCount: selectedStoreIds.length,
      noSalesStoreCount: noSalesStores.length,
      noSalesStores,
    },
    dedupeKey: `plum_dry_run_validation:no_sales:${input.targetBusiDate}:${noSalesStores
      .map((store) => store.storeId)
      .join(",")}`,
    recipients: input.recipients,
  });
}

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
  options: DryRunOptions = {},
): Promise<void> {
  const now = new Date();
  const deadlineAtMs = Date.now() + dryRunTimeoutMs();
  const targetDates = buildLookbackDates(targetBusiDate, 2);
  const BATCH_SIZE = 50;
  const counts = { rowsAttempted: 0, rowsUpserted: 0, rowsFailed: 0 };
  const failedRowsForRun: DbPlumIngestionRunFailedRow[] = [];
  const upsertedRowsForRun: DbPlumIngestionRunUpsertedRow[] = [];
  const toastRoutesForRun: ToastStoreDateRoute[] = [];
  const partialIssues: string[] = [];
  let sourceUsedForRun: "plum_pos" | "altametrics" | "mixed" = "plum_pos";

  try {
    const activeReportStoreIds = await getActiveRustyPlumStoreIds();
    if (activeReportStoreIds.length === 0) {
      throw new Error(
        "active Rusty Plum daily-sales report checklist is empty",
      );
    }
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion-dry-run] run=${runId} started for anchor_date=${targetBusiDate} window=${targetDates[targetDates.length - 1]}..${targetDates[0]}`,
    );

    for (const [index, busiDate] of targetDates.entries()) {
      console.log(
        `[plum-ingestion-dry-run] run=${runId} processing date ${index + 1}/${targetDates.length}: ${busiDate}`,
      );
      const dateRoutes = await resolveDateSourceRoutes({
        activeReportStoreIds,
        businessDate: busiDate,
      });
      toastRoutesForRun.push(...dateRoutes.toastRoutes);
      const plumStoreIds = dateRoutes.plumStoreIds;
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: "plum_pos",
        metricType: "sales",
        status: plumStoreIds.length > 0 ? "running" : "skipped",
        metadata: { routedStoreCount: plumStoreIds.length },
      });
      if (plumStoreIds.length === 0) {
        await markSourceStep({
          runId,
          businessDate: busiDate,
          sourceSystem: "plum_pos",
          metricType: "labor",
          status: "skipped",
          metadata: { reason: "no_plum_routed_stores" },
        });
        continue;
      }

      let payload: PlumSessionPayload | null = null;
      let payloadSource: "plum_pos" | "altametrics" = "plum_pos";
      let primaryDetail = "";
      try {
        payload = await runRustyPlumDailyFlashReport(busiDate, plumStoreIds, {
          queuePriority: "dry_run",
          timeoutMs: remainingDryRunMs(
            deadlineAtMs,
            `daily flash scrape for ${busiDate}`,
          ),
        });
      } catch (err) {
        primaryDetail = formatPlumError(err);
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
        activeRows = filterRowsResultToReportStores(activeRows, plumStoreIds);
      } else if (!primaryDetail) {
        primaryDetail = "primary scrape returned 0 store rows";
      }

      if (activeRows.rows.length === 0) {
        console.warn(
          `[plum-ingestion-dry-run] run=${runId} date=${busiDate} primary source had no usable rows; trying Altametrics fallback`,
        );
        try {
          await markSourceStep({
            runId,
            businessDate: busiDate,
            sourceSystem: "plum_pos",
            metricType: "sales",
            status: "failed",
            errorText: primaryDetail || "primary scrape returned 0 usable rows",
          });
          await markSourceStep({
            runId,
            businessDate: busiDate,
            sourceSystem: "altametrics",
            metricType: "sales",
            status: "running",
          });
          assertDryRunDeadline(
            deadlineAtMs,
            `Altametrics fallback for ${busiDate}`,
          );
          payload = await runRustyPlumAltametricsDailyFlashReport({
            busiDate,
            storeIds: plumStoreIds,
            timeoutMs: remainingDryRunMs(
              deadlineAtMs,
              `Altametrics fallback for ${busiDate}`,
            ),
          });
          payloadSource = "altametrics";
          await persistAltametricsResponseForRun({
            runId,
            businessDate: busiDate,
            payload,
          });
          activeRows = await buildUpsertRowsFromPayload({
            payload,
            targetBusiDate: busiDate,
            scrapedAt: now,
            source: "altametrics",
          });
          activeRows = filterRowsResultToReportStores(activeRows, plumStoreIds);
        } catch (err) {
          const fallbackDetail = formatPlumError(err);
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
      await recordClosedStoreSalesFlags({
        runId,
        businessDate: busiDate,
        rows: activeRows.rows,
        activeReportStoreIds,
      });

      for (let i = 0; i < activeRows.rows.length; i += BATCH_SIZE) {
        assertDryRunDeadline(deadlineAtMs, `sales upsert for ${busiDate}`);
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
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: payloadSource,
        metricType: "sales",
        status: "succeeded",
        rowsAttempted: payload?.stores?.length ?? activeRows.rows.length,
        rowsUpserted: activeRows.rows.length,
        rowsFailed: activeRows.failedStores.length,
      });

      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: "plum_pos",
        metricType: "labor",
        status: "running",
        metadata: { routedStoreCount: plumStoreIds.length },
      });
      const laborPayload = await runRustyPlumDailyLaborReport(
        busiDate,
        plumStoreIds,
        {
          queuePriority: "dry_run",
          timeoutMs: remainingDryRunMs(
            deadlineAtMs,
            `daily labor scrape for ${busiDate}`,
          ),
        },
      );
      const laborRows = filterRowsResultToReportStores(
        await buildLaborUpsertRowsFromPayload({
          payload: laborPayload,
          targetBusiDate: busiDate,
          scrapedAt: now,
          source: "plum_pos",
        }),
        plumStoreIds,
      );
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
        assertDryRunDeadline(deadlineAtMs, `labor upsert for ${busiDate}`);
        const batch = laborRows.rows.slice(i, i + BATCH_SIZE);
        const batchUpserted = await upsertPlumDailyStoreLabor(batch);
        counts.rowsUpserted += batchUpserted.length;
      }
      await updatePlumIngestionRunProgress(runId, counts);
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: "plum_pos",
        metricType: "labor",
        status: "succeeded",
        rowsAttempted: laborPayload.stores?.length ?? laborRows.rows.length,
        rowsUpserted: laborRows.rows.length,
        rowsFailed: laborRows.failedStores.length,
      });

      if (payloadSource === "altametrics") {
        sourceUsedForRun = "altametrics";
      }
    }

    if (toastRoutesForRun.length > 0) {
      sourceUsedForRun = "mixed";
      for (const entry of toastRoutesForRun) {
        await markSourceStep({
          runId,
          businessDate: entry.businessDate,
          sourceSystem: "toast_pos",
          metricType: "sales",
          status: "running",
          rowsAttempted: 1,
          metadata: { storeKey: entry.route.store_key },
        });
      }
      try {
        const toastResult = await ingestToastStoreDates({
          runId,
          routes: toastRoutesForRun,
          queuePriority: "dry_run",
          timeoutMs: remainingDryRunMs(deadlineAtMs, "Toast metrics scrape"),
        });
        counts.rowsAttempted += toastResult.rowsAttempted;
        counts.rowsUpserted += toastResult.rowsStaged;
        failedRowsForRun.push(...toastResult.failedRows);
        upsertedRowsForRun.push(...toastResult.upsertedRows);
        partialIssues.push(...toastResult.issues);
        counts.rowsFailed = failedRowsForRun.length;
        for (const entry of toastRoutesForRun) {
          const failedRow = toastResult.failedRows.find(
            (row) =>
              row.storeKey === entry.route.store_key &&
              row.reason.startsWith(`${entry.businessDate}:`),
          );
          const failed = Boolean(failedRow);
          const staged =
            failedRow?.reason.includes("toast_incomplete_") ?? false;
          await markSourceStep({
            runId,
            businessDate: entry.businessDate,
            sourceSystem: "toast_pos",
            metricType: "sales",
            status: failed ? "failed" : "succeeded",
            rowsAttempted: 1,
            rowsUpserted: failed && !staged ? 0 : 1,
            rowsFailed: failed ? 1 : 0,
            errorText: failed
              ? toastResult.issues.find((issue) =>
                  issue.startsWith(
                    `${entry.businessDate} #${entry.route.store_key}:`,
                  ),
                )
              : null,
          });
        }
      } catch (error) {
        const detail = formatPlumError(error);
        partialIssues.push(`Toast scrape failed: ${detail}`);
        for (const entry of toastRoutesForRun) {
          counts.rowsAttempted += 1;
          failedRowsForRun.push({
            storeKey: entry.route.store_key,
            reason: `${entry.businessDate}:toast_request_failed`,
          });
          await markSourceStep({
            runId,
            businessDate: entry.businessDate,
            sourceSystem: "toast_pos",
            metricType: "sales",
            status: "failed",
            rowsAttempted: 1,
            rowsFailed: 1,
            errorText: detail,
          });
        }
        counts.rowsFailed = failedRowsForRun.length;
        if (!options.suppressAlerts) {
          await sendRustyFailureAlert({
            source: "toast_ingestion_partial",
            summary: "Toast ingestion requires review",
            detail,
            recipients: options.alertRecipients,
            metadata: {
              runId,
              targetBusiDate,
              toastStoreDates: toastRoutesForRun.length,
              runType: "dry_run",
            },
            dedupeKey: `toast_ingestion_partial:${runId}:${targetBusiDate}`,
          });
        }
      }
      await updatePlumIngestionRunProgress(runId, counts);
    }

    assertDryRunDeadline(deadlineAtMs, "selected-store sales validation");
    if (!options.suppressAlerts) {
      await alertSelectedStoreNoSales({
        runId,
        targetBusiDate,
        recipients: options.alertRecipients,
      });
    }

    counts.rowsFailed = failedRowsForRun.length;
    if (partialIssues.length > 0) {
      await markPlumIngestionRunPartial(
        runId,
        counts,
        partialIssues.join(" | "),
        {
          sourceUsed: sourceUsedForRun,
          failedRows: failedRowsForRun,
          upsertedRows: upsertedRowsForRun,
        },
      );
      if (!options.suppressAlerts) {
        await sendRustyFailureAlert({
          source: "toast_ingestion_partial",
          summary: "Toast ingestion requires review",
          detail: partialIssues.join("\n"),
          recipients: options.alertRecipients,
          metadata: {
            runId,
            targetBusiDate,
            toastStoreDates: toastRoutesForRun.length,
            runType: "dry_run",
          },
          dedupeKey: `toast_ingestion_partial:${runId}:${targetBusiDate}`,
        });
      }
    } else {
      await markPlumIngestionRunSucceeded(runId, counts, sourceUsedForRun, {
        failedRows: failedRowsForRun,
        upsertedRows: upsertedRowsForRun,
      });
    }
    console.log(
      `[plum-ingestion-dry-run] run=${runId} DONE attempted=${counts.rowsAttempted} upserted=${counts.rowsUpserted} failed=${counts.rowsFailed}`,
    );
  } catch (err) {
    const detail = formatPlumError(err);
    console.error(
      `[plum-ingestion-dry-run] run=${runId} unexpected error: ${detail}`,
    );
    await failRunningPosIngestionRunSteps({
      runId,
      errorText: detail,
    }).catch(() => undefined);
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
  const toastRoutesForRun: ToastStoreDateRoute[] = [];
  const partialIssues: string[] = [];
  let sourceUsedForRun: "plum_pos" | "altametrics" | "mixed" = "plum_pos";

  try {
    const activeReportStoreIds = await getActiveRustyPlumStoreIds();
    if (activeReportStoreIds.length === 0) {
      throw new Error(
        "active Rusty Plum daily-sales report checklist is empty",
      );
    }
    // ── 1. Mark as running ──
    await markPlumIngestionRunRunning(runId);
    console.log(
      `[plum-ingestion] run=${runId} started for anchor_date=${targetBusiDate} lookback_days=${targetDates.length} window=${targetDates[targetDates.length - 1]}..${targetDates[0]}`,
    );

    for (const [index, busiDate] of targetDates.entries()) {
      console.log(
        `[plum-ingestion] run=${runId} processing date ${index + 1}/${targetDates.length}: ${busiDate}`,
      );
      const dateRoutes = await resolveDateSourceRoutes({
        activeReportStoreIds,
        businessDate: busiDate,
      });
      toastRoutesForRun.push(...dateRoutes.toastRoutes);
      const plumStoreIds = dateRoutes.plumStoreIds;
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: "plum_pos",
        metricType: "sales",
        status: plumStoreIds.length > 0 ? "running" : "skipped",
        metadata: { routedStoreCount: plumStoreIds.length },
      });
      if (plumStoreIds.length === 0) {
        await markSourceStep({
          runId,
          businessDate: busiDate,
          sourceSystem: "plum_pos",
          metricType: "labor",
          status: "skipped",
          metadata: { reason: "no_plum_routed_stores" },
        });
        continue;
      }

      // ── 2. Primary fetch: Plum weekly host-service ──
      let payload: PlumSessionPayload | null = null;
      let payloadSource: "plum_pos" | "altametrics" = "plum_pos";
      let primaryDetail = "";
      try {
        payload = await runRustyPlumDailyFlashReport(busiDate, plumStoreIds);
      } catch (err) {
        primaryDetail = formatPlumError(err);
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
        primaryRows = filterRowsResultToReportStores(primaryRows, plumStoreIds);
      } else if (!primaryDetail) {
        primaryDetail = "primary scrape returned 0 store rows";
      }

      let activeRows = primaryRows;
      if (activeRows.rows.length === 0) {
        console.warn(
          `[plum-ingestion] run=${runId} date=${busiDate} primary source had no usable rows; trying Altametrics fallback`,
        );
        try {
          await markSourceStep({
            runId,
            businessDate: busiDate,
            sourceSystem: "plum_pos",
            metricType: "sales",
            status: "failed",
            errorText: primaryDetail || "primary scrape returned 0 usable rows",
          });
          await markSourceStep({
            runId,
            businessDate: busiDate,
            sourceSystem: "altametrics",
            metricType: "sales",
            status: "running",
          });
          payload = await runRustyPlumAltametricsDailyFlashReport({
            busiDate,
            storeIds: plumStoreIds,
          });
          payloadSource = "altametrics";
          await persistAltametricsResponseForRun({
            runId,
            businessDate: busiDate,
            payload,
          });
          activeRows = await buildUpsertRowsFromPayload({
            payload,
            targetBusiDate: busiDate,
            scrapedAt: now,
            source: "altametrics",
          });
          activeRows = filterRowsResultToReportStores(activeRows, plumStoreIds);
        } catch (err) {
          const fallbackDetail = formatPlumError(err);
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
      await recordClosedStoreSalesFlags({
        runId,
        businessDate: busiDate,
        rows: activeRows.rows,
        activeReportStoreIds,
      });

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
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: payloadSource,
        metricType: "sales",
        status: "succeeded",
        rowsAttempted: finalStoresCount,
        rowsUpserted: activeRows.rows.length,
        rowsFailed: activeRows.failedStores.length,
      });

      // ── 6. Fetch + upsert labor metrics (same store/date set) ──
      await markSourceStep({
        runId,
        businessDate: busiDate,
        sourceSystem: "plum_pos",
        metricType: "labor",
        status: "running",
        metadata: { routedStoreCount: plumStoreIds.length },
      });
      const laborAttemptedAt = new Date();
      let observedLaborRows: StoreLaborUpsertRow[] = [];
      let observedLaborFailures: DbPlumIngestionRunFailedRow[] = [];
      const laborUpsertedStoreIds = new Set<number>();
      let laborObservationsPersisted = false;
      try {
        const laborPayload = await runRustyPlumDailyLaborReport(
          busiDate,
          plumStoreIds,
        );
        const laborRows = filterRowsResultToReportStores(
          await buildLaborUpsertRowsFromPayload({
            payload: laborPayload,
            targetBusiDate: busiDate,
            scrapedAt: now,
            source: "plum_pos",
          }),
          plumStoreIds,
        );
        observedLaborRows = laborRows.rows;
        observedLaborFailures = [
          ...(laborPayload.failedStores ?? []),
          ...laborRows.failedStores,
        ];
        if (laborRows.rows.length === 0) {
          throw new Error(`[${busiDate}] labor scrape returned 0 usable rows`);
        }

        if (laborRows.failedStores.length > 0) {
          failedRowsForRun.push(
            ...withDateOnFailedRows(laborRows.failedStores, busiDate, "labor_"),
          );
          counts.rowsFailed = failedRowsForRun.length;
        }

        for (let i = 0; i < laborRows.rows.length; i += BATCH_SIZE) {
          const batch = laborRows.rows.slice(i, i + BATCH_SIZE);
          const batchUpserted = await upsertPlumDailyStoreLabor(batch);
          for (const saved of batchUpserted) {
            laborUpsertedStoreIds.add(saved.store_id);
          }
        }

        const observationWriteFailures = await recordRustyLaborObservations({
          runId,
          sourceRunType: "rusty_plum_ingestion",
          attemptedAt: laborAttemptedAt,
          storeIdNums: plumStoreIds,
          businessDate: busiDate,
          rows: observedLaborRows,
          failedStores: observedLaborFailures,
          upsertedStoreIds: laborUpsertedStoreIds,
        });
        laborObservationsPersisted = true;
        failedRowsForRun.push(
          ...observationWriteFailures.map((failure) => ({
            storeKey: failure.storeKey,
            reason: `${failure.businessDate}:labor_observation_write_failed`,
          })),
        );
        counts.rowsFailed = failedRowsForRun.length;

        await updatePlumIngestionRunProgress(runId, counts);
        await markSourceStep({
          runId,
          businessDate: busiDate,
          sourceSystem: "plum_pos",
          metricType: "labor",
          status: "succeeded",
          rowsAttempted: laborRows.rows.length + laborRows.failedStores.length,
          rowsUpserted: laborUpsertedStoreIds.size,
          rowsFailed: laborRows.failedStores.length,
          metadata: {
            observationWriteFailures: observationWriteFailures.length,
          },
        });

        console.log(
          `[plum-ingestion] run=${runId} date=${busiDate} labor upserted=${laborUpsertedStoreIds.size} attempted=${laborRows.rows.length} failed=${laborRows.failedStores.length}`,
        );
      } catch (laborError) {
        const laborDetail = formatPlumError(laborError);
        const observationWriteFailures: ObservationWriteFailure[] = [];
        if (!laborObservationsPersisted) {
          observationWriteFailures.push(
            ...(await recordRustyLaborObservations({
              runId,
              sourceRunType: "rusty_plum_ingestion",
              attemptedAt: laborAttemptedAt,
              storeIdNums: plumStoreIds,
              businessDate: busiDate,
              rows: observedLaborRows,
              failedStores: observedLaborFailures,
              upsertedStoreIds: laborUpsertedStoreIds,
              sourceFailure: laborDetail,
            })),
          );
        }
        failedRowsForRun.push(
          ...observationWriteFailures.map((failure) => ({
            storeKey: failure.storeKey,
            reason: `${failure.businessDate}:labor_observation_write_failed`,
          })),
        );
        counts.rowsFailed = failedRowsForRun.length;
        await markSourceStep({
          runId,
          businessDate: busiDate,
          sourceSystem: "plum_pos",
          metricType: "labor",
          status: "failed",
          rowsAttempted: plumStoreIds.length,
          rowsUpserted: laborUpsertedStoreIds.size,
          rowsFailed: plumStoreIds.length,
          errorText: laborDetail,
          metadata: {
            observationWriteFailures: observationWriteFailures.length,
          },
        }).catch((stepError) => {
          console.error(
            `[plum-ingestion] run=${runId} date=${busiDate} failed to mark labor step failed:`,
            stepError,
          );
        });
        throw laborError;
      }

      if (payloadSource === "altametrics") {
        sourceUsedForRun = "altametrics";
      }
    }

    if (toastRoutesForRun.length > 0) {
      sourceUsedForRun = "mixed";
      for (const entry of toastRoutesForRun) {
        await markSourceStep({
          runId,
          businessDate: entry.businessDate,
          sourceSystem: "toast_pos",
          metricType: "sales",
          status: "running",
          rowsAttempted: 1,
          metadata: { storeKey: entry.route.store_key },
        });
      }
      try {
        const toastResult = await ingestToastStoreDates({
          runId,
          routes: toastRoutesForRun,
          queuePriority: "production",
        });
        counts.rowsAttempted += toastResult.rowsAttempted;
        counts.rowsUpserted += toastResult.rowsStaged;
        failedRowsForRun.push(...toastResult.failedRows);
        upsertedRowsForRun.push(...toastResult.upsertedRows);
        partialIssues.push(...toastResult.issues);
        counts.rowsFailed = failedRowsForRun.length;
        for (const entry of toastRoutesForRun) {
          const failedRow = toastResult.failedRows.find(
            (row) =>
              row.storeKey === entry.route.store_key &&
              row.reason.startsWith(`${entry.businessDate}:`),
          );
          const failed = Boolean(failedRow);
          const staged =
            failedRow?.reason.includes("toast_incomplete_") ?? false;
          await markSourceStep({
            runId,
            businessDate: entry.businessDate,
            sourceSystem: "toast_pos",
            metricType: "sales",
            status: failed ? "failed" : "succeeded",
            rowsAttempted: 1,
            rowsUpserted: failed && !staged ? 0 : 1,
            rowsFailed: failed ? 1 : 0,
            errorText: failed
              ? toastResult.issues.find((issue) =>
                  issue.startsWith(
                    `${entry.businessDate} #${entry.route.store_key}:`,
                  ),
                )
              : null,
          });
        }
      } catch (error) {
        const detail = formatPlumError(error);
        partialIssues.push(`Toast scrape failed: ${detail}`);
        for (const entry of toastRoutesForRun) {
          counts.rowsAttempted += 1;
          failedRowsForRun.push({
            storeKey: entry.route.store_key,
            reason: `${entry.businessDate}:toast_request_failed`,
          });
          await markSourceStep({
            runId,
            businessDate: entry.businessDate,
            sourceSystem: "toast_pos",
            metricType: "sales",
            status: "failed",
            rowsAttempted: 1,
            rowsFailed: 1,
            errorText: detail,
          });
        }
        counts.rowsFailed = failedRowsForRun.length;
        await sendRustyFailureAlert({
          source: "toast_ingestion_partial",
          summary: "Toast ingestion requires review",
          detail,
          metadata: {
            runId,
            targetBusiDate,
            toastStoreDates: toastRoutesForRun.length,
            runType: "ingestion",
          },
          dedupeKey: `toast_ingestion_partial:${runId}:${targetBusiDate}`,
        });
      }
      await updatePlumIngestionRunProgress(runId, counts);
    }

    // ── 7. Mark as succeeded ──
    if (partialIssues.length > 0) {
      await markPlumIngestionRunPartial(
        runId,
        counts,
        partialIssues.join(" | "),
        {
          sourceUsed: sourceUsedForRun,
          failedRows: failedRowsForRun,
          upsertedRows: upsertedRowsForRun,
        },
      );
      await sendRustyFailureAlert({
        source: "toast_ingestion_partial",
        summary: "Toast ingestion requires review",
        detail: partialIssues.join("\n"),
        metadata: {
          runId,
          targetBusiDate,
          toastStoreDates: toastRoutesForRun.length,
        },
        dedupeKey: `toast_ingestion_partial:${runId}:${targetBusiDate}`,
      });
    } else {
      await markPlumIngestionRunSucceeded(runId, counts, sourceUsedForRun, {
        failedRows: failedRowsForRun,
        upsertedRows: upsertedRowsForRun,
      });
    }
    console.log(
      `[plum-ingestion] run=${runId} DONE — attempted=${counts.rowsAttempted} upserted=${counts.rowsUpserted} failed=${counts.rowsFailed}`,
    );
  } catch (err) {
    const detail = formatPlumError(err);
    console.error(`[plum-ingestion] run=${runId} unexpected error: ${detail}`);
    await failRunningPosIngestionRunSteps({
      runId,
      errorText: detail,
    }).catch(() => undefined);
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
