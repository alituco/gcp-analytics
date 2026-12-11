import {
  hotColdAccessCoverage,
  hotColdAccessNotice,
  requireHotColdCompleteWeeks,
  HotColdScopeUnavailableError,
} from "../../accessV2/hotColdScope";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import {
  clearStaleDunnHotColdRuns,
  createDunnHotColdRefreshRun,
  failDunnHotColdRefreshRun,
  getDunnHotColdAnalysisData,
  getPublishedDunnHotColdRuleSet,
  listDunnHotColdAvailableWeeks,
  listDunnHotColdFiscalPeriods,
  listDunnHotColdFiscalWeekOptions,
  listDunnHotColdRefreshRuns,
  listDunnHotColdStores,
  publishDunnHotColdWeek,
  type DunnHotColdAggregateRow,
  type DunnHotColdFiscalPeriod,
  type DunnHotColdFiscalWeekOption,
  type DunnHotColdRefreshRunSummary,
  type DunnHotColdTriggerType,
  type DunnHotColdWeeklyAggregateRow,
} from "../../../repositories/dunnHotCold.repo";
import {
  dunnHotColdSourceThroughDate,
  type DunnHotColdSourceReadiness,
  type DunnHotColdSourceRow,
} from "./sourceQuery.service";
import { classifyDunnHotColdRawWeek } from "./classifier.service";
import {
  extractDunnHotColdSnapshot,
  readDunnHotColdSnapshotWeek,
  validateDunnHotColdSnapshot,
} from "./snapshot.service";
import {
  getDunnLtoRangeReadiness,
  type DunnLtoRangeReadiness,
} from "../dunnLtoReadiness.service";

const BRAND_KEY = "dunn_brothers";
const DUNN_TIMEZONE = "America/Chicago";

export class DunnHotColdError extends Error {
  constructor(
    public readonly code:
      | "invalid_week"
      | "invalid_period"
      | "current_week"
      | "no_rule_set"
      | "source_incomplete"
      | "source_conflict"
      | "backfill_confirmation_required"
      | "not_published",
    message: string,
    public readonly incompleteDates?: readonly string[],
  ) {
    super(message);
    this.name = "DunnHotColdError";
  }
}

export function assertDunnHotColdBackfillConfirmation(
  triggerType: DunnHotColdTriggerType,
  confirmedHistoricalBackfill: boolean,
): void {
  if (triggerType === "backfill" && !confirmedHistoricalBackfill) {
    throw new DunnHotColdError(
      "backfill_confirmation_required",
      "Historical backfills require an explicitly confirmed range",
    );
  }
}

export type DunnHotColdCompletenessGate =
  | Readonly<{
      policy: "dunn_lto_daily";
      startDate: string;
      endDate: string;
      evaluatedAt: string;
    }>
  | Readonly<{
      policy: "confirmed_historical_backfill";
    }>;

export function validateDunnHotColdPublicationReadiness(input: {
  triggerType: DunnHotColdTriggerType;
  sourceReadiness: DunnHotColdSourceReadiness;
  dailyReadiness?: DunnLtoRangeReadiness | null;
  expectedDayCount?: number;
}): DunnHotColdCompletenessGate {
  validateDunnHotColdSourceReadiness(
    input.sourceReadiness,
    input.expectedDayCount,
  );

  if (input.triggerType === "backfill") {
    return { policy: "confirmed_historical_backfill" };
  }

  if (!input.dailyReadiness?.isComplete) {
    const incompleteDates = input.dailyReadiness?.incompleteDates ?? [];
    const detail =
      incompleteDates.length > 0
        ? incompleteDates.join(", ")
        : "daily completeness results unavailable";
    throw new DunnHotColdError(
      "source_incomplete",
      `Source failed Dunn daily completeness checks for: ${detail}`,
      incompleteDates,
    );
  }

  return {
    policy: "dunn_lto_daily",
    startDate: input.dailyReadiness.startDate,
    endDate: input.dailyReadiness.endDate,
    evaluatedAt: input.dailyReadiness.evaluatedAt,
  };
}

function assertYmd(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new DunnHotColdError("invalid_week", `${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new DunnHotColdError("invalid_week", `${field} is not a valid date`);
  }
}

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function mondayForYmd(ymd: string): string {
  assertYmd(ymd, "date");
  const date = new Date(`${ymd}T00:00:00.000Z`);
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - (day === 0 ? 6 : day - 1));
  return date.toISOString().slice(0, 10);
}

export function currentMonday(now = new Date()): string {
  const localDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: DUNN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return mondayForYmd(localDate);
}

export function dunnHotColdAnalysisWindow(
  selectedWeek: string,
  weeks: 4 | 8 | 12,
): { windowStart: string; windowEnd: string } {
  return {
    windowStart: addDays(selectedWeek, -(weeks - 1) * 7),
    windowEnd: selectedWeek,
  };
}

export function dunnHotColdYesterday(now = new Date()): string {
  const localDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: DUNN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return addDays(localDate, -1);
}

export function dunnHotColdWeekDataThrough(
  weekStart: string,
  now = new Date(),
): string {
  assertYmd(weekStart, "weekStart");
  if (mondayForYmd(weekStart) !== weekStart) {
    throw new DunnHotColdError("invalid_week", "weekStart must be a Monday");
  }
  const yesterday = dunnHotColdYesterday(now);
  if (weekStart > yesterday) {
    throw new DunnHotColdError(
      "current_week",
      "This week has no completed business days yet",
    );
  }
  return [addDays(weekStart, 6), yesterday].sort()[0];
}

/** Only a contiguous prefix of complete business days can be published as WTD. */
export function dunnHotColdCompleteThrough(
  weekStart: string,
  rangeEnd: string,
  readiness: DunnLtoRangeReadiness,
): string {
  const firstIncomplete = readiness.incompleteDates
    .filter((date) => date >= weekStart && date <= rangeEnd)
    .sort()[0];
  const cutoff = firstIncomplete ? addDays(firstIncomplete, -1) : rangeEnd;
  if (cutoff < weekStart) {
    throw new DunnHotColdError(
      "source_incomplete",
      `No complete business days for week ${weekStart}`,
    );
  }
  return cutoff;
}

function inclusiveDays(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
}

const CLASSIFICATIONS = new Set(["hot", "cold", "unclassified"]);
const CLASSIFICATION_METHODS = new Set([
  "explicit_hot",
  "explicit_cold",
  "fixed_rule",
  "variable_missing_modifier",
  "conflicting_modifiers",
  "unmapped",
]);

export function validateDunnHotColdOutput(
  rows: readonly DunnHotColdSourceRow[],
  weekStart: string,
  weekEnd = addDays(weekStart, 6),
): Record<string, unknown> {
  if (rows.length === 0) {
    throw new Error(
      "Classifier returned zero output rows; publication refused",
    );
  }
  const physicalKeys = new Set<string>();
  const rowCounts = { hot: 0, cold: 0, unclassified: 0 };
  const quantities = { hot: 0, cold: 0, unclassified: 0 };
  for (const [index, row] of rows.entries()) {
    if (row.businessDate < weekStart || row.businessDate > weekEnd) {
      throw new Error(
        `Output row ${index} date ${row.businessDate} is outside ${weekStart} through ${weekEnd}`,
      );
    }
    const key = [
      row.storeIdNum,
      row.businessDate,
      row.receiptKey,
      row.itemJn,
    ].join("\u0000");
    if (physicalKeys.has(key)) {
      throw new Error(`Duplicate physical item key at output row ${index}`);
    }
    physicalKeys.add(key);
    if (!Number.isFinite(row.quantity)) {
      throw new Error(`Output row ${index} has a non-finite quantity`);
    }
    if (
      !Number.isSafeInteger(row.parentNetSalesCents) ||
      !Number.isSafeInteger(row.modifierNetSalesCents)
    ) {
      throw new Error(`Output row ${index} has a non-integer cent amount`);
    }
    if (!CLASSIFICATIONS.has(row.classification)) {
      throw new Error(`Output row ${index} has an invalid classification`);
    }
    if (!CLASSIFICATION_METHODS.has(row.classificationMethod)) {
      throw new Error(
        `Output row ${index} has an invalid classification method`,
      );
    }
    rowCounts[row.classification] += 1;
    quantities[row.classification] += row.quantity;
  }
  const reconciledRows =
    rowCounts.hot + rowCounts.cold + rowCounts.unclassified;
  if (reconciledRows !== rows.length || physicalKeys.size !== rows.length) {
    throw new Error("Output classification totals do not reconcile");
  }
  const classifiedRows = rowCounts.hot + rowCounts.cold;
  return {
    outputRowCount: rows.length,
    rowCounts,
    quantities,
    mappingCoveragePercent: Number(
      ((classifiedRows / rows.length) * 100).toFixed(4),
    ),
  };
}

export function validateDunnHotColdSourceReadiness(
  readiness: DunnHotColdSourceReadiness,
  expectedDayCount = 7,
): void {
  if (
    expectedDayCount < 1 ||
    expectedDayCount > 7 ||
    readiness.sourceDayCount !== expectedDayCount ||
    readiness.sourceRowCount === 0
  ) {
    throw new DunnHotColdError(
      "source_incomplete",
      `Source has ${readiness.sourceDayCount}/${expectedDayCount} days and ${readiness.sourceRowCount} rows`,
    );
  }
  if (readiness.sourceConflictingPhysicalKeyCount > 0) {
    throw new DunnHotColdError(
      "source_conflict",
      `Source has ${readiness.sourceConflictingPhysicalKeyCount} physical item keys with conflicting rows at the latest ingestion timestamp`,
    );
  }
}

export function aggregateDunnHotColdWeeklyRows(
  rows: readonly DunnHotColdSourceRow[],
): DunnHotColdWeeklyAggregateRow[] {
  type MutableAggregate = {
    storeIdNum: number;
    itemId: string;
    itemName: string;
    drinkName: string | null;
    resolvedTemperature: DunnHotColdSourceRow["classification"];
    classificationMethod: DunnHotColdSourceRow["classificationMethod"];
    quantity: number;
    receipts: Set<string>;
    parentLineCount: number;
    parentNetSalesCents: number;
    modifierNetSalesCents: number;
  };
  const grouped = new Map<string, MutableAggregate>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.storeIdNum,
      row.itemId,
      row.itemName,
      row.drinkName,
      row.classification,
      row.classificationMethod,
    ]);
    let aggregate = grouped.get(key);
    if (!aggregate) {
      aggregate = {
        storeIdNum: row.storeIdNum,
        itemId: row.itemId,
        itemName: row.itemName,
        drinkName: row.drinkName,
        resolvedTemperature: row.classification,
        classificationMethod: row.classificationMethod,
        quantity: 0,
        receipts: new Set<string>(),
        parentLineCount: 0,
        parentNetSalesCents: 0,
        modifierNetSalesCents: 0,
      };
      grouped.set(key, aggregate);
    }
    aggregate.quantity += row.quantity;
    aggregate.receipts.add(row.receiptKey);
    aggregate.parentLineCount += 1;
    aggregate.parentNetSalesCents += row.parentNetSalesCents;
    aggregate.modifierNetSalesCents += row.modifierNetSalesCents;
  }
  return [...grouped.values()]
    .map(({ receipts, ...row }) => {
      if (!Number.isFinite(row.quantity)) {
        throw new Error("Weekly aggregate produced a non-finite quantity");
      }
      if (
        !Number.isSafeInteger(row.parentNetSalesCents) ||
        !Number.isSafeInteger(row.modifierNetSalesCents)
      ) {
        throw new Error("Weekly aggregate produced an unsafe cent total");
      }
      return {
        ...row,
        orderCount: receipts.size,
      };
    })
    .sort(
      (left, right) =>
        left.storeIdNum - right.storeIdNum ||
        left.itemId.localeCompare(right.itemId, "en", { numeric: true }) ||
        left.itemName.localeCompare(right.itemName) ||
        left.resolvedTemperature.localeCompare(right.resolvedTemperature) ||
        left.classificationMethod.localeCompare(right.classificationMethod),
    );
}

export type DunnHotColdRefreshResult = Readonly<{
  runId: number;
  weekStart: string;
  rowCount: number;
}>;

export type DunnHotColdDataStatus = Readonly<{
  latestPublication: {
    weekStart: string;
    weekEnd: string;
    publishedAt: string;
    dataThrough: string;
    isPartial: boolean;
  } | null;
  refreshableWeeks: DunnHotColdFiscalWeekOption[];
  recentRuns: DunnHotColdRefreshRunSummary[];
  schedule: {
    weekday: "Daily";
    time: "06:00";
    timezone: typeof DUNN_TIMEZONE;
  };
}>;

export async function getDunnHotColdDataStatus(
  now = new Date(),
): Promise<DunnHotColdDataStatus> {
  const latestCompletedWeek = mondayForYmd(dunnHotColdYesterday(now));
  const recentCompletedWeeks = Array.from({ length: 12 }, (_, index) =>
    addDays(latestCompletedWeek, index * -7),
  );
  const [availableWeeks, recentRuns, refreshableWeeks] = await Promise.all([
    listDunnHotColdAvailableWeeks(),
    listDunnHotColdRefreshRuns(),
    listDunnHotColdFiscalWeekOptions(recentCompletedWeeks),
  ]);
  const latest = availableWeeks[0] ?? null;
  return {
    latestPublication: latest
      ? {
          weekStart: latest.weekStart,
          weekEnd: addDays(latest.weekStart, 6),
          publishedAt: latest.generatedAt,
          dataThrough: latest.dataThrough,
          isPartial: latest.isPartial,
        }
      : null,
    refreshableWeeks,
    recentRuns,
    schedule: {
      weekday: "Daily",
      time: "06:00",
      timezone: DUNN_TIMEZONE,
    },
  };
}

export class DunnHotColdBatchRefreshError extends Error {
  constructor(
    public readonly failures: ReadonlyArray<{
      weekStart: string;
      error: Error;
    }>,
    public readonly successes: readonly DunnHotColdRefreshResult[],
  ) {
    super(
      `Dunn hot/cold refresh failed for ${failures.map((failure) => failure.weekStart).join(", ")}`,
    );
    this.name = "DunnHotColdBatchRefreshError";
  }
}

function snapshotRoot(): string {
  const configured = process.env.DUNN_HOT_COLD_SNAPSHOT_ROOT?.trim();
  return configured
    ? path.resolve(configured)
    : path.resolve(process.cwd(), "scratch", "dunn-hot-cold-snapshots");
}

export function dunnHotColdSnapshotDirectory(
  startDate: string,
  endDate: string,
  sourceThroughDate = dunnHotColdSourceThroughDate(endDate),
): string {
  return path.join(
    snapshotRoot(),
    `${startDate}_to_${endDate}_through_${sourceThroughDate}`,
  );
}

function dailyReadinessForWeek(
  range: DunnLtoRangeReadiness,
  weekStart: string,
  weekEnd: string,
): DunnLtoRangeReadiness {
  const incompleteDates = range.incompleteDates.filter(
    (date) => date >= weekStart && date <= weekEnd,
  );
  return {
    startDate: weekStart,
    endDate: weekEnd,
    isComplete: incompleteDates.length === 0,
    incompleteDates,
    evaluatedAt: range.evaluatedAt,
  };
}

function assertRuleSetCoversWeek(
  ruleSet: NonNullable<
    Awaited<ReturnType<typeof getPublishedDunnHotColdRuleSet>>
  >,
  weekStart: string,
  weekEnd: string,
): void {
  if (
    weekStart < ruleSet.effectiveStartDate ||
    (ruleSet.effectiveEndDate && weekEnd > ruleSet.effectiveEndDate)
  ) {
    throw new DunnHotColdError(
      "no_rule_set",
      `Published rule set is not effective for ${weekStart} through ${weekEnd}`,
    );
  }
}

function refreshRangeEnd(
  weekStarts: readonly string[],
  dataThrough?: string,
  now?: Date,
): string {
  const latest = weekStarts.at(-1)!;
  const maximum = dunnHotColdWeekDataThrough(latest, now);
  if (dataThrough != null) {
    assertYmd(dataThrough, "dataThrough");
    if (dataThrough < latest || dataThrough > dunnHotColdYesterday(now)) {
      throw new DunnHotColdError(
        "invalid_week",
        "dataThrough must include the selected weeks and exclude today",
      );
    }
  }
  return dataThrough && dataThrough < maximum ? dataThrough : maximum;
}

/**
 * Publishes many weeks from one rules-independent, file-backed source extract.
 * No Athena calls occur in this function; reruns and mapping changes replay the
 * local snapshot. Scheduled/manual completeness is loaded once for the entire
 * range rather than once per week.
 */
export async function refreshDunnHotColdWeeksFromSnapshot(input: {
  weekStarts: readonly string[];
  snapshotDirectory: string;
  triggerType?: DunnHotColdTriggerType;
  requestedByUserId?: number | null;
  confirmedHistoricalBackfill?: boolean;
  dataThrough?: string;
  now?: Date;
}): Promise<DunnHotColdRefreshResult[]> {
  const triggerType = input.triggerType ?? "manual";
  assertDunnHotColdBackfillConfirmation(
    triggerType,
    input.confirmedHistoricalBackfill === true,
  );
  const weekStarts = [...new Set(input.weekStarts)].sort();
  if (weekStarts.length === 0) return [];
  for (const weekStart of weekStarts) {
    dunnHotColdWeekDataThrough(weekStart, input.now);
  }
  const rangeStart = weekStarts[0];
  const rangeEnd = refreshRangeEnd(weekStarts, input.dataThrough, input.now);
  const manifest = await validateDunnHotColdSnapshot({
    directory: input.snapshotDirectory,
    startDate: rangeStart,
    endDate: rangeEnd,
  });
  const ruleSet = await getPublishedDunnHotColdRuleSet();
  if (!ruleSet) {
    throw new DunnHotColdError(
      "no_rule_set",
      "No published Dunn hot/cold classification rule set exists",
    );
  }
  for (const weekStart of weekStarts) {
    assertRuleSetCoversWeek(
      ruleSet,
      weekStart,
      [addDays(weekStart, 6), rangeEnd].sort()[0],
    );
  }
  await clearStaleDunnHotColdRuns();
  const dailyReadiness =
    triggerType === "backfill"
      ? null
      : await getDunnLtoRangeReadiness(rangeStart, rangeEnd, input.now);
  const successes: DunnHotColdRefreshResult[] = [];
  const failures: Array<{ weekStart: string; error: Error }> = [];

  for (const weekStart of weekStarts) {
    const weekEnd = addDays(weekStart, 6);
    const targetThrough = [weekEnd, rangeEnd].sort()[0];
    const snapshotWeek = manifest.weeks.find(
      (week) => week.weekStart === weekStart,
    );
    let runId: number | null = null;
    try {
      if (!snapshotWeek) {
        throw new DunnHotColdError(
          "source_incomplete",
          `Snapshot contains no source rows for ${weekStart}`,
        );
      }
      const dataThrough =
        dailyReadiness && targetThrough < weekEnd
          ? dunnHotColdCompleteThrough(weekStart, targetThrough, dailyReadiness)
          : targetThrough;
      const rawRows = await readDunnHotColdSnapshotWeek({
        directory: input.snapshotDirectory,
        week: snapshotWeek,
      });
      const processed = classifyDunnHotColdRawWeek(
        rawRows.filter((row) => row.businessDate <= dataThrough),
        ruleSet.rules,
      );
      const completenessGate = validateDunnHotColdPublicationReadiness({
        triggerType,
        sourceReadiness: processed.readiness,
        expectedDayCount: inclusiveDays(weekStart, dataThrough),
        dailyReadiness: dailyReadiness
          ? dailyReadinessForWeek(dailyReadiness, weekStart, dataThrough)
          : null,
      });
      const metadata = validateDunnHotColdOutput(
        processed.rows,
        weekStart,
        dataThrough,
      );
      const weeklyRows = aggregateDunnHotColdWeeklyRows(processed.rows);
      runId = await createDunnHotColdRefreshRun({
        ruleSetId: ruleSet.id,
        ruleSnapshotHash: ruleSet.contentHash,
        weekStart,
        weekEnd,
        triggerType,
        requestedByUserId: input.requestedByUserId,
      });
      await publishDunnHotColdWeek({
        runId,
        ruleSetId: ruleSet.id,
        ruleSnapshotHash: ruleSet.contentHash,
        weekStart,
        readiness: processed.readiness,
        rows: weeklyRows,
        metadata: {
          ...metadata,
          dataThrough,
          isPartial: dataThrough < weekEnd,
          completenessGate,
          weeklyAggregateRowCount: weeklyRows.length,
          sourceSnapshot: {
            schemaVersion: manifest.schemaVersion,
            source: manifest.source,
            queryExecutionId: manifest.queryExecutionId,
            dataScannedBytes: manifest.dataScannedBytes,
            extractedAt: manifest.extractedAt,
            extractionStartedAt:
              manifest.extractionStartedAt ?? manifest.extractedAt,
            weekFileSha256: snapshotWeek.sha256,
            weekRawRowCount: snapshotWeek.rowCount,
          },
        },
      });
      successes.push({ runId, weekStart, rowCount: processed.rows.length });
    } catch (error) {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      if (runId != null) {
        const code =
          normalized instanceof DunnHotColdError
            ? normalized.code
            : "refresh_failed";
        await failDunnHotColdRefreshRun(runId, code, normalized.message);
      }
      failures.push({ weekStart, error: normalized });
    }
  }

  if (failures.length > 0) {
    throw new DunnHotColdBatchRefreshError(failures, successes);
  }
  return successes;
}

/** One Athena extraction for the entire range, followed by local processing. */
export async function refreshDunnHotColdWeeks(input: {
  weekStarts: readonly string[];
  triggerType?: DunnHotColdTriggerType;
  requestedByUserId?: number | null;
  confirmedHistoricalBackfill?: boolean;
  dataThrough?: string;
  now?: Date;
  snapshotDirectory?: string;
}): Promise<DunnHotColdRefreshResult[]> {
  const triggerType = input.triggerType ?? "manual";
  assertDunnHotColdBackfillConfirmation(
    triggerType,
    input.confirmedHistoricalBackfill === true,
  );
  const weekStarts = [...new Set(input.weekStarts)].sort();
  if (weekStarts.length === 0) return [];
  for (const weekStart of weekStarts) {
    dunnHotColdWeekDataThrough(weekStart, input.now);
  }
  if (input.snapshotDirectory) {
    return refreshDunnHotColdWeeksFromSnapshot({
      ...input,
      weekStarts,
      snapshotDirectory: input.snapshotDirectory,
    });
  }
  const startDate = weekStarts[0];
  const endDate = refreshRangeEnd(weekStarts, input.dataThrough, input.now);
  const sourceThroughDate = dunnHotColdSourceThroughDate(endDate, input.now);
  // Fail cheap Postgres/configuration checks before starting a paid Athena
  // extraction.
  const ruleSet = await getPublishedDunnHotColdRuleSet();
  if (!ruleSet) {
    throw new DunnHotColdError(
      "no_rule_set",
      "No published Dunn hot/cold classification rule set exists",
    );
  }
  for (const weekStart of weekStarts) {
    assertRuleSetCoversWeek(
      ruleSet,
      weekStart,
      [addDays(weekStart, 6), endDate].sort()[0],
    );
  }
  const baseDirectory = dunnHotColdSnapshotDirectory(
    startDate,
    endDate,
    sourceThroughDate,
  );
  // Daily retries must see new source arrivals even when date bounds are equal.
  // Explicit historical snapshots still remain reusable for mapping replays.
  const directory =
    triggerType === "backfill"
      ? baseDirectory
      : `${baseDirectory}_refresh_${randomUUID()}`;
  try {
    await extractDunnHotColdSnapshot({
      startDate,
      endDate,
      directory,
      sourceThroughDate,
    });
    return await refreshDunnHotColdWeeksFromSnapshot({
      ...input,
      weekStarts,
      snapshotDirectory: directory,
    });
  } finally {
    // Only this attempt's unique runtime directory is disposable. Never remove
    // explicit or historical snapshots used to replay mapping revisions.
    if (triggerType !== "backfill")
      await rm(directory, { recursive: true, force: true });
  }
}

export async function refreshDunnHotColdWeek(input: {
  weekStart: string;
  triggerType?: DunnHotColdTriggerType;
  requestedByUserId?: number | null;
  confirmedHistoricalBackfill?: boolean;
  dataThrough?: string;
  now?: Date;
}): Promise<DunnHotColdRefreshResult> {
  dunnHotColdWeekDataThrough(input.weekStart, input.now);
  const triggerType = input.triggerType ?? "manual";
  assertDunnHotColdBackfillConfirmation(
    triggerType,
    input.confirmedHistoricalBackfill === true,
  );
  const [result] = await refreshDunnHotColdWeeks({
    weekStarts: [input.weekStart],
    triggerType,
    requestedByUserId: input.requestedByUserId,
    confirmedHistoricalBackfill: input.confirmedHistoricalBackfill,
    dataThrough: input.dataThrough,
    now: input.now,
  });
  return result;
}

function blankAggregate(key: string, label: string): DunnHotColdAggregateRow {
  return {
    key,
    label,
    hotQuantity: 0,
    coldQuantity: 0,
    unknownQuantity: 0,
    hotNetSales: 0,
    coldNetSales: 0,
    unknownNetSales: 0,
    classifiedLineCount: 0,
    unclassifiedLineCount: 0,
    mappingCoveragePercent: 0,
  };
}

export function buildDunnHotColdNavigationWeeks(
  available: ReadonlyArray<{
    weekStart: string;
    dataThrough?: string;
    isPartial?: boolean;
  }>,
): DunnHotColdWeek[] {
  return available.map((entry) => ({
    ...blankAggregate(entry.weekStart, entry.weekStart),
    weekStart: entry.weekStart,
    weekEnd: addDays(entry.weekStart, 6),
    dataThrough: entry.dataThrough ?? addDays(entry.weekStart, 6),
    isPartial: entry.isPartial ?? false,
  }));
}

function weekPeriod(
  weekStart: string,
  periods: readonly DunnHotColdFiscalPeriod[],
): {
  periodLabel: string;
  weekNumber: number;
} {
  const period = periods.find(
    (entry) => weekStart >= entry.startDate && weekStart <= entry.endDate,
  );
  if (!period) return { periodLabel: "", weekNumber: 0 };
  const elapsed =
    new Date(`${weekStart}T00:00:00.000Z`).getTime() -
    new Date(`${period.startDate}T00:00:00.000Z`).getTime();
  return {
    periodLabel: `P${period.periodNumber}`,
    weekNumber: Math.max(1, Math.floor(elapsed / (7 * 86_400_000)) + 1),
  };
}

type DunnHotColdPeriodSelection = DunnHotColdAggregateRow & {
  periodKey: string;
  fiscalYear: number;
  periodNumber: number;
  quarterNumber: number;
  startDate: string;
  endDate: string;
  dataStartDate: string;
  dataThrough: string;
  isComplete: boolean;
};

function periodSelection(
  period: DunnHotColdFiscalPeriod,
  aggregate: DunnHotColdAggregateRow,
): DunnHotColdPeriodSelection {
  return {
    ...aggregate,
    key: period.periodKey,
    label: `P${period.periodNumber}`,
    periodKey: period.periodKey,
    fiscalYear: period.fiscalYear,
    periodNumber: period.periodNumber,
    quarterNumber: period.quarterNumber,
    startDate: period.startDate,
    endDate: period.endDate,
    dataStartDate: period.firstPublishedWeek,
    dataThrough: period.dataThrough,
    isComplete: period.isComplete,
  };
}

export type DunnHotColdWeek = DunnHotColdAggregateRow & {
  weekStart: string;
  weekEnd: string;
  dataThrough: string;
  isPartial: boolean;
  periodLabel?: string;
  weekNumber?: number;
};

export type DunnHotColdAnalysisResponse = Readonly<{
  accessCoverage?: ReturnType<typeof hotColdAccessNotice>;
  brandKey: typeof BRAND_KEY;
  generatedAt: string;
  sourceThrough: string;
  latestCompletedWeek: string;
  selectedWeek: DunnHotColdWeek;
  priorWeek: DunnHotColdWeek | null;
  weeklyTrend: DunnHotColdWeek[];
  selectedPeriod: DunnHotColdPeriodSelection | null;
  priorPeriod: DunnHotColdPeriodSelection | null;
  availableWeeks: DunnHotColdWeek[];
  availablePeriods: DunnHotColdPeriodSelection[];
  stores: Array<{ storeId: string; storeName: string }>;
  totals: DunnHotColdAggregateRow;
  periods: Array<DunnHotColdAggregateRow & { periodKey: string }>;
  items: Array<DunnHotColdAggregateRow & { itemId: string; itemName: string }>;
  storeBreakdown: Array<
    DunnHotColdAggregateRow & { storeId: string; storeName: string }
  >;
  unclassifiedItems: Array<{
    itemId: string;
    itemName: string;
    quantity: number;
    netSales: number;
  }>;
}>;

export async function getDunnHotColdAnalysis(input: {
  storeIds: number[];
  availableStoreIds: number[];
  weeks: 4 | 8 | 12;
  weekStart?: string;
  periodStart?: string;
  view?: "week" | "period";
}): Promise<DunnHotColdAnalysisResponse> {
  // Pin immutable refresh-run IDs before reading aggregates or period coverage.
  // A concurrent publication then cannot mix new totals with older WTD labels.
  if (input.weekStart)
    requireHotColdCompleteWeeks(
      input.storeIds,
      input.weekStart,
      input.weekStart,
    );
  const rawAvailable = await listDunnHotColdAvailableWeeks();
  const available = rawAvailable.filter(
    (week) =>
      hotColdAccessCoverage(input.storeIds, week.weekStart, week.weekStart)
        ?.status !== "unavailable",
  );
  const [rawFiscalPeriods, stores] = await Promise.all([
    listDunnHotColdFiscalPeriods(available),
    listDunnHotColdStores(input.availableStoreIds),
  ]);
  const requestedPeriod = rawFiscalPeriods.find(
    (period) => period.startDate === input.periodStart,
  );
  if (requestedPeriod)
    requireHotColdCompleteWeeks(
      input.storeIds,
      requestedPeriod.startDate,
      addDays(requestedPeriod.endDate, -6),
    );
  const fiscalPeriods = rawFiscalPeriods.filter(
    (period) =>
      hotColdAccessCoverage(
        input.storeIds,
        period.startDate,
        addDays(period.endDate, -6),
      )?.status !== "unavailable",
  );
  const latest = available[0];
  if (!latest) {
    if (hotColdAccessNotice())
      throw new HotColdScopeUnavailableError(
        {
          policy: "complete_store_weeks",
          status: "unavailable",
          expectedStoreWeeks: 0,
          coveredStoreWeeks: 0,
          withheldStoreWeeks: 0,
        },
        "No published complete authorized store-weeks are available for this selection.",
      );
    const fallback = addDays(currentMonday(), -7);
    return {
      brandKey: BRAND_KEY,
      generatedAt: new Date().toISOString(),
      sourceThrough: addDays(fallback, 6),
      latestCompletedWeek: fallback,
      selectedWeek: {
        ...blankAggregate(fallback, fallback),
        weekStart: fallback,
        weekEnd: addDays(fallback, 6),
        dataThrough: addDays(fallback, 6),
        isPartial: false,
        ...weekPeriod(fallback, fiscalPeriods),
      },
      priorWeek: null,
      weeklyTrend: [],
      selectedPeriod: null,
      priorPeriod: null,
      availableWeeks: [],
      availablePeriods: [],
      stores: stores.map((store) => ({
        storeId: String(store.storeId),
        storeName: store.storeName,
      })),
      totals: blankAggregate(fallback, fallback),
      periods: [],
      items: [],
      storeBreakdown: [],
      unclassifiedItems: [],
    };
  }
  const periodMode = input.view === "period" || Boolean(input.periodStart);
  if (input.weekStart && periodMode) {
    throw new DunnHotColdError(
      "invalid_period",
      "Select either a week or a period, not both",
    );
  }
  const selectedFiscalPeriod = input.periodStart
    ? fiscalPeriods.find((period) => period.startDate === input.periodStart)
    : periodMode
      ? fiscalPeriods[0]
      : null;
  if (input.periodStart && !selectedFiscalPeriod) {
    throw new DunnHotColdError(
      "not_published",
      `Period starting ${input.periodStart} has no published data`,
    );
  }
  const selectedWeek =
    selectedFiscalPeriod?.lastPublishedWeek ??
    input.weekStart ??
    latest.weekStart;
  if (!selectedFiscalPeriod) dunnHotColdWeekDataThrough(selectedWeek);
  if (
    !selectedFiscalPeriod &&
    !available.some((entry) => entry.weekStart === selectedWeek)
  ) {
    throw new DunnHotColdError(
      "not_published",
      `Week ${selectedWeek} is not published for the selected stores`,
    );
  }
  const selectionStartWeek =
    selectedFiscalPeriod?.firstPublishedWeek ?? selectedWeek;
  const selectionEndWeek =
    selectedFiscalPeriod?.lastPublishedWeek ?? selectedWeek;
  const trendWeek = selectedFiscalPeriod?.lastPublishedWeek ?? selectedWeek;
  const { windowStart, windowEnd } = dunnHotColdAnalysisWindow(
    trendWeek,
    input.weeks,
  );
  requireHotColdCompleteWeeks(
    input.storeIds,
    selectionStartWeek,
    selectionEndWeek,
  );
  const data = await getDunnHotColdAnalysisData({
    publications: available,
    storeIds: input.storeIds,
    selectionStartWeek,
    selectionEndWeek,
    selectedWeekCutoff: trendWeek,
    windowStart,
    windowEnd,
  });
  const weeks = data.weeks
    .filter(
      (week) =>
        hotColdAccessCoverage(input.storeIds, week.key, week.key)?.status !==
        "unavailable",
    )
    .map((week) => ({
      ...week,
      weekStart: week.key,
      weekEnd: addDays(week.key, 6),
      dataThrough:
        available.find((entry) => entry.weekStart === week.key)?.dataThrough ??
        addDays(week.key, 6),
      isPartial:
        available.find((entry) => entry.weekStart === week.key)?.isPartial ??
        false,
      ...weekPeriod(week.key, fiscalPeriods),
    }));
  const selectedWeekAggregate = selectedFiscalPeriod
    ? weeks.find((week) => week.weekStart === trendWeek)
    : undefined;
  const selected = selectedWeekAggregate ??
    weeks.find((week) => week.weekStart === selectedWeek) ?? {
      ...(!selectedFiscalPeriod
        ? data.totals
        : blankAggregate(selectedWeek, selectedWeek)),
      weekStart: selectedWeek,
      weekEnd: addDays(selectedWeek, 6),
      dataThrough:
        available.find((entry) => entry.weekStart === selectedWeek)
          ?.dataThrough ?? addDays(selectedWeek, 6),
      isPartial:
        available.find((entry) => entry.weekStart === selectedWeek)
          ?.isPartial ?? false,
      ...weekPeriod(selectedWeek, fiscalPeriods),
    };
  const selectedIndex = weeks.findIndex(
    (week) => week.weekStart === selectedWeek,
  );
  const previous = selectedIndex > 0 ? weeks[selectedIndex - 1] : null;
  // Weekly storage cannot compare matching weekdays: omit misleading WTD/full-week deltas.
  const priorWeek =
    !selected.isPartial &&
    previous &&
    !previous.isPartial &&
    previous.weekStart === addDays(selected.weekStart, -7)
      ? previous
      : null;
  const periodAggregates = new Map(
    data.periods.map((period) => [period.key, period] as const),
  );
  const availablePeriods = fiscalPeriods.map((period) =>
    periodSelection(
      period,
      periodAggregates.get(period.periodKey) ??
        blankAggregate(period.periodKey, `P${period.periodNumber}`),
    ),
  );
  const selectedPeriod = selectedFiscalPeriod
    ? periodSelection(selectedFiscalPeriod, data.totals)
    : null;
  const selectedPeriodIndex = selectedFiscalPeriod
    ? fiscalPeriods.findIndex(
        (period) => period.periodKey === selectedFiscalPeriod.periodKey,
      )
    : -1;
  const priorFiscalPeriod =
    selectedPeriodIndex >= 0
      ? fiscalPeriods[selectedPeriodIndex + 1]
      : undefined;
  const priorPeriod = priorFiscalPeriod
    ? periodSelection(
        priorFiscalPeriod,
        periodAggregates.get(priorFiscalPeriod.periodKey) ??
          blankAggregate(
            priorFiscalPeriod.periodKey,
            `P${priorFiscalPeriod.periodNumber}`,
          ),
      )
    : null;
  const items = data.items.map((item) => {
    const separator = item.key.indexOf("|");
    return {
      ...item,
      itemId: separator >= 0 ? item.key.slice(0, separator) : item.key,
      itemName: item.label,
    };
  });
  const displayFiscalPeriod =
    selectedFiscalPeriod ??
    fiscalPeriods.find(
      (entry) =>
        selectedWeek >= entry.startDate && selectedWeek <= entry.endDate,
    );
  return {
    brandKey: BRAND_KEY,
    ...(hotColdAccessNotice() ? { accessCoverage: hotColdAccessNotice() } : {}),
    generatedAt:
      selectedFiscalPeriod?.generatedAt ??
      available.find((entry) => entry.weekStart === selectedWeek)
        ?.generatedAt ??
      latest.generatedAt,
    sourceThrough: selectedFiscalPeriod?.dataThrough ?? selected.dataThrough,
    latestCompletedWeek:
      available.find((entry) => !entry.isPartial)?.weekStart ??
      addDays(currentMonday(), -7),
    selectedWeek: selected,
    priorWeek,
    weeklyTrend: weeks,
    selectedPeriod,
    priorPeriod,
    // Navigation is intentionally independent from the 4/8/12-week chart
    // window so every published historical week remains reachable.
    availableWeeks: buildDunnHotColdNavigationWeeks(available),
    availablePeriods,
    stores: stores.map((store) => ({
      storeId: String(store.storeId),
      storeName: store.storeName,
    })),
    totals: data.totals,
    periods: availablePeriods
      .filter(
        (period) =>
          period.fiscalYear === displayFiscalPeriod?.fiscalYear &&
          period.periodNumber <= (displayFiscalPeriod?.periodNumber ?? 0),
      )
      .sort((left, right) => left.periodNumber - right.periodNumber),
    items,
    storeBreakdown: data.stores.map((store) => ({
      ...store,
      storeId: store.key,
      storeName: store.label,
    })),
    unclassifiedItems: items
      .filter(
        (item) =>
          item.unclassifiedLineCount > 0 ||
          item.unknownQuantity !== 0 ||
          item.unknownNetSales !== 0,
      )
      .sort(
        (left, right) =>
          Math.abs(right.unknownQuantity) - Math.abs(left.unknownQuantity) ||
          Math.abs(right.unknownNetSales) - Math.abs(left.unknownNetSales) ||
          left.label.localeCompare(right.label),
      )
      .map((item) => ({
        itemId: item.itemId,
        itemName: item.itemName,
        quantity: item.unknownQuantity,
        netSales: item.unknownNetSales,
      })),
  };
}
