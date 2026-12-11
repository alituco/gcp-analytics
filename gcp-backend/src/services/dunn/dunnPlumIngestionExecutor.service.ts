import {
  type DbPlumIngestionRunFailedRow,
  markPlumIngestionRunFailed,
  markPlumIngestionRunPartial,
  markPlumIngestionRunSucceeded,
  upsertPlumDailyStoreLabor,
  upsertPlumHourlyStoreLabor,
} from "../../repositories/plumIngestion.repo";
import { upsertMetricIngestionObservation } from "../../repositories/metricQuality.repo";
import type { MetricIngestionOutcome } from "../dataQuality/metricReliability.types";
import {
  formatPlumError,
  runDunnPlumDailyLaborReport,
  runDunnPlumItemMixReport,
  type PlumSessionPayload,
} from "../plum/rustyPlumProxy.service";
import {
  startMappingRun,
  finishMappingRun,
  failMappingRun,
} from "./itemSales/mappingIngestion";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import { refreshDunnDailyStoreSales } from "./dunnDailyStoreSalesRefresh.service";

import {
  addFailure,
  buildWindowDates,
  createSalesWindowAudit,
  ingestPlumSalesWindow,
  normalizeStoreKey,
  type PlumWindowRunOptions,
} from "../plum/plumSalesWindow.service";

const BRAND_KEY = "dunn_brothers";
const DEFAULT_LOOKBACK_DAYS = 7;
const BATCH_SIZE = 50;

type ExpectedDunnStore = {
  store_id: number;
  store_key: string;
};

type DunnDailyLaborRow = {
  brandKey: typeof BRAND_KEY;
  storeId: number;
  businessDate: string;
  laborHours: string;
  laborCost: string;
  laborPctNetSales: string | null;
  guestPerLaborHour: string | null;
  ordersPerLaborHour: string | null;
  scrapedAt: Date;
  noData: boolean;
  source: "plum_pos";
  rawPayload: string | null;
};

type DunnHourlyLaborRow = {
  brandKey: typeof BRAND_KEY;
  storeId: number;
  businessDate: string;
  hourIndex: number;
  laborMinutes: string;
  laborHours: string;
  laborCost: string;
  salesCents: number;
  grossSalesCents: number;
  transCount: number;
  guestCount: number;
  itemCount: number;
  checkAvgCents: string | null;
  idealMinutes: string | null;
  idealHours: string | null;
  splh: string | null;
  scrapedAt: Date;
  noData: boolean;
  source: "plum_pos";
  rawPayload: string | null;
};

type DunnLaborObservationCandidate = {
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

type DunnObservationWriteFailure = {
  storeKey: string;
  businessDate: string;
  detail: string;
};

function parseNullableNumber(raw: unknown, decimals: number): string | null {
  const text = String(raw ?? "")
    .replace(/[,$]/g, "")
    .trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value.toFixed(decimals) : null;
}

function parseRawPayload(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return null;
  }
}

function buildLaborRows(input: {
  payload: PlumSessionPayload;
  expectedByKey: Map<string, ExpectedDunnStore>;
  allowedDates: Set<string>;
  targetBusiDate: string;
  scrapedAt: Date;
}): {
  dailyRows: DunnDailyLaborRow[];
  hourlyRows: DunnHourlyLaborRow[];
  failures: DbPlumIngestionRunFailedRow[];
} {
  const dailyRows: DunnDailyLaborRow[] = [];
  const hourlyRows: DunnHourlyLaborRow[] = [];
  const failures: DbPlumIngestionRunFailedRow[] = [];
  const dailyKeys = new Set<string>();
  const hourlyCounts = new Map<string, number>();

  for (const store of input.payload.stores) {
    const storeKey = normalizeStoreKey(store.store_id);
    const businessDate = String(store.busiDate ?? "").slice(0, 10);
    const expectedStore = input.expectedByKey.get(storeKey);
    if (!expectedStore || !input.allowedDates.has(businessDate)) continue;

    const statusCode = String(store.status_code ?? "").trim();
    if (statusCode !== "200" && statusCode !== "no_data") {
      failures.push({
        storeKey,
        reason: `labor_${businessDate}:http_${statusCode || "unknown"}`,
      });
      continue;
    }

    const laborHours = parseNullableNumber(store.labor_hours, 4);
    const laborCost = parseNullableNumber(store.labor_cost, 2);
    const noData =
      statusCode === "no_data" ||
      store.no_data === true ||
      (laborHours === null && laborCost === null);
    const key = `${storeKey}|${businessDate}`;
    dailyKeys.add(key);
    dailyRows.push({
      brandKey: BRAND_KEY,
      storeId: expectedStore.store_id,
      businessDate,
      laborHours: laborHours ?? "0.0000",
      laborCost: laborCost ?? "0.00",
      laborPctNetSales: noData
        ? null
        : parseNullableNumber(store.labor_pct_net_sales, 4),
      guestPerLaborHour: noData
        ? null
        : parseNullableNumber(store.guest_per_labor_hour, 4),
      ordersPerLaborHour: noData
        ? null
        : parseNullableNumber(store.orders_per_labor_hour, 4),
      scrapedAt: input.scrapedAt,
      noData,
      source: "plum_pos",
      rawPayload: parseRawPayload(store.raw_plum_dsr),
    });
  }

  for (const row of input.payload.hourlyLabor ?? []) {
    const storeKey = normalizeStoreKey(row.store_id);
    const businessDate = String(row.busiDate ?? "").slice(0, 10);
    const expectedStore = input.expectedByKey.get(storeKey);
    if (!expectedStore || businessDate !== input.targetBusiDate) continue;
    if (row.hour_index < 0 || row.hour_index > 23) {
      failures.push({
        storeKey,
        reason: `labor_${businessDate}:invalid_hour_${row.hour_index}`,
      });
      continue;
    }
    const hourlyKey = `${storeKey}|${businessDate}`;
    hourlyCounts.set(hourlyKey, (hourlyCounts.get(hourlyKey) ?? 0) + 1);
    hourlyRows.push({
      brandKey: BRAND_KEY,
      storeId: expectedStore.store_id,
      businessDate,
      hourIndex: row.hour_index,
      laborMinutes: parseNullableNumber(row.labor_minutes, 2) ?? "0.00",
      laborHours: parseNullableNumber(row.labor_hours, 4) ?? "0.0000",
      laborCost: parseNullableNumber(row.labor_cost, 2) ?? "0.00",
      salesCents: Math.max(0, row.sales_cents),
      grossSalesCents: Math.max(0, row.gross_sales_cents),
      transCount: Math.max(0, row.trans_count),
      guestCount: Math.max(0, row.guest_count),
      itemCount: Math.max(0, row.item_count),
      checkAvgCents: parseNullableNumber(row.check_avg_cents, 2),
      idealMinutes: parseNullableNumber(row.ideal_minutes, 2),
      idealHours: parseNullableNumber(row.ideal_hours, 4),
      splh: parseNullableNumber(row.splh, 4),
      scrapedAt: input.scrapedAt,
      noData: row.no_data,
      source: "plum_pos",
      rawPayload: parseRawPayload(row.raw_plum_dsr),
    });
  }

  for (const storeKey of input.expectedByKey.keys()) {
    for (const businessDate of input.allowedDates) {
      if (!dailyKeys.has(`${storeKey}|${businessDate}`)) {
        failures.push({
          storeKey,
          reason: `labor_${businessDate}:missing_daily_row`,
        });
      }
    }
    const hourlyCount =
      hourlyCounts.get(`${storeKey}|${input.targetBusiDate}`) ?? 0;
    if (hourlyCount !== 24) {
      failures.push({
        storeKey,
        reason: `labor_${input.targetBusiDate}:hourly_bucket_count_${hourlyCount}`,
      });
    }
  }

  return { dailyRows, hourlyRows, failures };
}

function buildDunnLaborObservationCandidates(input: {
  expectedStores: ExpectedDunnStore[];
  businessDates: string[];
  rows: DunnDailyLaborRow[];
  failures: DbPlumIngestionRunFailedRow[];
  upsertedKeys: Set<string>;
  sourceFailure?: string | null;
}): DunnLaborObservationCandidate[] {
  const rowByStoreDate = new Map<string, DunnDailyLaborRow>();
  const storeKeyByDbId = new Map(
    input.expectedStores.map((store) => [
      store.store_id,
      normalizeStoreKey(store.store_key),
    ]),
  );
  for (const row of input.rows) {
    const storeKey = storeKeyByDbId.get(row.storeId);
    if (!storeKey) continue;
    rowByStoreDate.set(`${storeKey}|${row.businessDate}`, row);
  }

  const candidates: DunnLaborObservationCandidate[] = [];
  for (const store of input.expectedStores) {
    const storeKey = normalizeStoreKey(store.store_key);
    for (const businessDate of input.businessDates) {
      const row = rowByStoreDate.get(`${storeKey}|${businessDate}`);
      const upserted = input.upsertedKeys.has(
        `${store.store_id}|${businessDate}`,
      );
      const dailyFailure = input.failures.find(
        (failure) =>
          normalizeStoreKey(failure.storeKey) === storeKey &&
          failure.reason.startsWith(`labor_${businessDate}:`) &&
          !failure.reason.includes(":invalid_hour_") &&
          !failure.reason.includes(":hourly_bucket_count_"),
      );
      const sourceError = input.sourceFailure ?? dailyFailure?.reason ?? null;

      if (row && upserted && !sourceError) {
        candidates.push({
          storeKey,
          storeId: store.store_id,
          businessDate,
          outcome: row.noData ? "source_no_data" : "success_data",
          recordsReceived: 1,
          recordsUpserted: 1,
          errorCode: null,
          errorDetail: null,
          noData: row.noData,
        });
        continue;
      }

      const errorDetail =
        sourceError ?? (row ? "fact_upsert_missing" : "missing_daily_row");
      candidates.push({
        storeKey,
        storeId: store.store_id,
        businessDate,
        outcome: "failed",
        recordsReceived: row ? 1 : 0,
        recordsUpserted: upserted ? 1 : 0,
        errorCode: errorDetail.slice(0, 120),
        errorDetail,
        noData: row?.noData ?? null,
      });
    }
  }
  return candidates;
}

async function persistDunnLaborObservations(input: {
  runId: number;
  sourceRunType: "dunn_plum_ingestion";
  attemptedAt: Date;
  completedAt: Date;
  candidates: DunnLaborObservationCandidate[];
}): Promise<DunnObservationWriteFailure[]> {
  const failures: DunnObservationWriteFailure[] = [];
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

export const dunnPlumIngestionTestUtils = {
  buildLaborRows,
  buildLaborObservationCandidates: buildDunnLaborObservationCandidates,
  partitionFailures,
  partialRunSummary,
};

function partitionFailures(failures: DbPlumIngestionRunFailedRow[]): {
  salesFailures: DbPlumIngestionRunFailedRow[];
  laborFailures: DbPlumIngestionRunFailedRow[];
} {
  const salesFailures: DbPlumIngestionRunFailedRow[] = [];
  const laborFailures: DbPlumIngestionRunFailedRow[] = [];

  for (const failure of failures) {
    if (failure.reason.startsWith("labor_")) {
      laborFailures.push(failure);
    } else {
      salesFailures.push(failure);
    }
  }

  return { salesFailures, laborFailures };
}

function partialRunSummary(
  salesIssueCount: number,
  laborIssueCount: number,
): string {
  if (salesIssueCount > 0 && laborIssueCount > 0) {
    return `${salesIssueCount} Dunn sales issue(s) and ${laborIssueCount} labor issue(s) were detected; valid rows were saved`;
  }
  if (salesIssueCount > 0) {
    return `${salesIssueCount} Dunn sales issue(s) were detected; valid sales rows were saved`;
  }
  return `${laborIssueCount} Dunn labor issue(s) were detected; sales ingestion completed`;
}

async function checkItemMappings(runId: number, date: string) {
  let claim: string | null = null;
  try {
    claim = await startMappingRun(runId);
    if (!claim) return;
    const rows = await runDunnPlumItemMixReport(date);
    await finishMappingRun(runId, date, rows, claim);
  } catch (error) {
    const detail = formatPlumError(error);
    console.error(
      `[dunn-plum-ingestion] run=${runId} item mapping failed: ${detail}`,
    );
    if (claim) await failMappingRun(runId, detail, claim);
  }
}

export async function executeDunnPlumIngestion(
  runId: number,
  targetBusiDate: string,
  options: PlumWindowRunOptions = {},
): Promise<void> {
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const windowDates = buildWindowDates(targetBusiDate, lookbackDays);
  const windowStart = windowDates[0] ?? targetBusiDate;
  const audit = createSalesWindowAudit();
  const { counts, failures, upsertedRows } = audit;

  let mappingCheck: Promise<void> | undefined;
  function checkMappingsOnce() {
    if (options.dryRun) return;
    mappingCheck ??= checkItemMappings(runId, targetBusiDate).catch((error) => {
      console.error(
        `[dunn-plum-ingestion] run=${runId} could not record mapping status`,
        error,
      );
    });
    return mappingCheck;
  }

  try {
    const {
      expectedStores,
      expectedByKey,
      expectedStoreNumbers,
      allowedDates,
      payload,
    } = await ingestPlumSalesWindow({
      brandKey: BRAND_KEY,
      runId,
      targetBusiDate,
      windowDates,
      dryRun: options.dryRun,
      audit,
    });

    let dailyLaborUpserted = 0;
    let hourlyLaborUpserted = 0;
    let laborRawArchivePath: string | undefined;
    const laborAttemptedAt = new Date();
    let laborRowsForObservations: DunnDailyLaborRow[] = [];
    let laborFailuresForObservations: DbPlumIngestionRunFailedRow[] = [];
    const laborUpsertedKeys = new Set<string>();
    let laborObservationsPersisted = false;

    // Sales are independently complete at this point. Labor remains visible in
    // run details and labor coverage tables, but it must not trigger sales alerts.
    await refreshDunnDailyStoreSales(windowStart, targetBusiDate);

    try {
      const laborPayload = await runDunnPlumDailyLaborReport(
        targetBusiDate,
        expectedStoreNumbers,
        {
          lookbackDays: windowDates.length,
          queuePriority: options.dryRun ? "dry_run" : "production",
        },
      );
      laborRawArchivePath = laborPayload.rawArchivePath;
      for (const failed of laborPayload.failedStores ?? []) {
        addFailure(
          failures,
          normalizeStoreKey(failed.storeKey),
          `labor_${failed.reason}`,
        );
      }
      const laborRows = buildLaborRows({
        payload: laborPayload,
        expectedByKey,
        allowedDates,
        targetBusiDate,
        scrapedAt: new Date(),
      });
      laborRowsForObservations = laborRows.dailyRows;
      laborFailuresForObservations = [
        ...(laborPayload.failedStores ?? []).map((failure) => ({
          storeKey: normalizeStoreKey(failure.storeKey),
          reason: `labor_${failure.reason}`,
        })),
        ...laborRows.failures,
      ];
      for (const failed of laborRows.failures) {
        addFailure(failures, failed.storeKey, failed.reason);
      }

      if (laborRows.dailyRows.length === 0) {
        addFailure(
          failures,
          "all",
          `labor_${targetBusiDate}:no_usable_daily_rows`,
        );
      } else {
        for (
          let index = 0;
          index < laborRows.dailyRows.length;
          index += BATCH_SIZE
        ) {
          const saved = await upsertPlumDailyStoreLabor(
            laborRows.dailyRows.slice(index, index + BATCH_SIZE),
          );
          dailyLaborUpserted += saved.length;
          for (const row of saved) {
            laborUpsertedKeys.add(`${row.store_id}|${row.business_date}`);
          }
        }
      }

      if (!options.dryRun) {
        const observationFailures = await persistDunnLaborObservations({
          runId,
          sourceRunType: "dunn_plum_ingestion",
          attemptedAt: laborAttemptedAt,
          completedAt: new Date(),
          candidates: buildDunnLaborObservationCandidates({
            expectedStores,
            businessDates: windowDates,
            rows: laborRowsForObservations,
            failures: laborFailuresForObservations,
            upsertedKeys: laborUpsertedKeys,
          }),
        });
        laborObservationsPersisted = true;
        for (const failure of observationFailures) {
          addFailure(
            failures,
            failure.storeKey,
            `labor_${failure.businessDate}:observation_write_failed`,
          );
        }
      }

      if (laborRows.dailyRows.length > 0) {
        for (
          let index = 0;
          index < laborRows.hourlyRows.length;
          index += BATCH_SIZE
        ) {
          hourlyLaborUpserted += (
            await upsertPlumHourlyStoreLabor(
              laborRows.hourlyRows.slice(index, index + BATCH_SIZE),
            )
          ).length;
        }
      }
      console.log(
        `[dunn-plum-ingestion] run=${runId} labor daily=${dailyLaborUpserted}/${laborRows.dailyRows.length} hourly=${hourlyLaborUpserted}/${laborRows.hourlyRows.length}`,
      );
    } catch (laborError) {
      const laborDetail = formatPlumError(laborError);
      if (!options.dryRun && !laborObservationsPersisted) {
        const observationFailures = await persistDunnLaborObservations({
          runId,
          sourceRunType: "dunn_plum_ingestion",
          attemptedAt: laborAttemptedAt,
          completedAt: new Date(),
          candidates: buildDunnLaborObservationCandidates({
            expectedStores,
            businessDates: windowDates,
            rows: laborRowsForObservations,
            failures: laborFailuresForObservations,
            upsertedKeys: laborUpsertedKeys,
            sourceFailure: laborDetail,
          }),
        });
        for (const failure of observationFailures) {
          addFailure(
            failures,
            failure.storeKey,
            `labor_${failure.businessDate}:observation_write_failed`,
          );
        }
      }
      addFailure(
        failures,
        "all",
        `labor_${targetBusiDate}:scrape_failed:${laborDetail}`,
      );
      console.error(
        `[dunn-plum-ingestion] run=${runId} labor failed without affecting sales alerts: ${laborDetail}`,
      );
    }

    await checkMappingsOnce();
    const failedRows = [...failures.values()];
    const { salesFailures, laborFailures } = partitionFailures(failedRows);
    counts.rowsFailed = Math.max(counts.rowsFailed, failedRows.length);

    if (failedRows.length > 0) {
      const summary = partialRunSummary(
        salesFailures.length,
        laborFailures.length,
      );
      await markPlumIngestionRunPartial(runId, counts, summary, {
        failedRows,
        upsertedRows,
      });
      if (salesFailures.length > 0) {
        await sendPlumFailureAlert({
          brandKey: BRAND_KEY,
          source: "plum_ingestion_partial",
          summary: `${salesFailures.length} Dunn sales issue(s) were detected; valid sales rows were saved`,
          detail: salesFailures
            .slice(0, 100)
            .map((row) => `- ${row.storeKey}: ${row.reason}`)
            .join("\n"),
          metadata: {
            runId,
            targetBusiDate,
            windowStart,
            expectedStores: expectedStores.length,
            rowsUpserted: counts.rowsUpserted,
            salesIssues: salesFailures.length,
            laborIssues: laborFailures.length,
            dailyLaborUpserted,
            hourlyLaborUpserted,
            dryRun: options.dryRun === true,
            rawArchivePath: payload.rawArchivePath,
            laborRawArchivePath,
          },
          dedupeKey: `dunn_plum_partial:${runId}:${targetBusiDate}`,
          recipients: options.alertRecipients,
        });
      }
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
    await checkMappingsOnce();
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
