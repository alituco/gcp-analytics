import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../services/accessV2/sqlScope";
import {
  getAccessExecution,
  getAccessScope,
} from "../services/accessV2/runtime";
import type { PoolClient } from "pg";

import { pool } from "../config/db";
import type {
  DunnHotColdRule,
  DunnHotColdSourceReadiness,
} from "../services/dunn/hotCold/sourceQuery.service";

export type DunnHotColdPublishedRuleSet = Readonly<{
  id: number;
  version: string;
  label: string;
  contentHash: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  rules: DunnHotColdRule[];
}>;

export type DunnHotColdTriggerType = "scheduled" | "manual" | "backfill";

export type DunnHotColdRefreshRunSummary = Readonly<{
  id: number;
  weekStart: string;
  weekEnd: string;
  triggerType: DunnHotColdTriggerType;
  status: "running" | "succeeded" | "failed";
  sourceDayCount: number | null;
  sourceRowCount: number | null;
  classifiedRowCount: number | null;
  unclassifiedRowCount: number | null;
  sourceMaxIngestedAt: string | null;
  requestedByUserId: number | null;
  errorCode: string | null;
  errorDetail: string | null;
  startedAt: string;
  finishedAt: string | null;
  publishedAt: string | null;
}>;

export type DunnHotColdFiscalWeekOption = Readonly<{
  weekStart: string;
  weekEnd: string;
  fiscalYear: number;
  periodNumber: number;
  weekNumber: number;
}>;

export type DunnHotColdWeeklyAggregateRow = Readonly<{
  storeIdNum: number;
  itemId: string;
  itemName: string;
  drinkName: string | null;
  resolvedTemperature: "hot" | "cold" | "unclassified";
  classificationMethod:
    | "explicit_hot"
    | "explicit_cold"
    | "fixed_rule"
    | "variable_missing_modifier"
    | "conflicting_modifiers"
    | "unmapped";
  quantity: number;
  orderCount: number;
  parentLineCount: number;
  parentNetSalesCents: number;
  modifierNetSalesCents: number;
}>;

export async function getPublishedDunnHotColdRuleSet(): Promise<DunnHotColdPublishedRuleSet | null> {
  const result = await pool.query<{
    id: string | number;
    version: string;
    label: string;
    content_hash: string;
    effective_start_date: string;
    effective_end_date: string | null;
  }>(
    `SELECT id, version, label, content_hash,
            effective_start_date::text, effective_end_date::text
       FROM public.dunn_hot_cold_rule_sets
      WHERE status = 'published'
      LIMIT 1`,
  );
  const row = result.rows[0];
  if (!row) return null;
  const rules = await pool.query<{
    item_id: string;
    button_name: string;
    drink_name: string | null;
    classification: DunnHotColdRule["classification"];
  }>(
    `SELECT item_id, button_name, drink_name, classification
       FROM public.dunn_hot_cold_rules
      WHERE rule_set_id = $1
      ORDER BY item_id, button_name_norm`,
    [row.id],
  );
  return {
    id: Number(row.id),
    version: row.version,
    label: row.label,
    contentHash: row.content_hash,
    effectiveStartDate: String(row.effective_start_date).slice(0, 10),
    effectiveEndDate: row.effective_end_date
      ? String(row.effective_end_date).slice(0, 10)
      : null,
    rules: rules.rows.map((rule) => ({
      itemId: rule.item_id,
      buttonName: rule.button_name,
      drinkName: rule.drink_name,
      classification: rule.classification,
    })),
  };
}

export async function createDunnHotColdRefreshRun(input: {
  ruleSetId: number;
  ruleSnapshotHash: string;
  weekStart: string;
  weekEnd: string;
  triggerType: DunnHotColdTriggerType;
  requestedByUserId?: number | null;
}): Promise<number> {
  const { rows } = await pool.query<{ id: string | number }>(
    `INSERT INTO public.dunn_hot_cold_refresh_runs (
       rule_set_id, rule_snapshot_hash, week_start, week_end, trigger_type, requested_by_user_id
     ) VALUES ($1, $2, $3::date, $4::date, $5, $6)
     RETURNING id`,
    [
      input.ruleSetId,
      input.ruleSnapshotHash,
      input.weekStart,
      input.weekEnd,
      input.triggerType,
      input.requestedByUserId ?? null,
    ],
  );
  return Number(rows[0].id);
}

export async function failDunnHotColdRefreshRun(
  runId: number,
  errorCode: string,
  errorDetail: string,
): Promise<void> {
  await pool.query(
    `UPDATE public.dunn_hot_cold_refresh_runs
        SET status = 'failed',
            error_code = $2,
            error_detail = left($3, 4000),
            finished_at = now()
      WHERE id = $1 AND status = 'running'`,
    [runId, errorCode, errorDetail],
  );
}

async function insertRows(
  client: PoolClient,
  runId: number,
  ruleSetId: number,
  ruleSnapshotHash: string,
  sourceMaxIngestedAt: string | null,
  weekStart: string,
  rows: readonly DunnHotColdWeeklyAggregateRow[],
): Promise<void> {
  const chunkSize = 1500;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const batch = rows.slice(offset, offset + chunkSize);
    const values: unknown[] = [];
    const tuples = batch.map((row, index) => {
      const base = index * 16;
      values.push(
        runId,
        ruleSetId,
        ruleSnapshotHash,
        sourceMaxIngestedAt,
        weekStart,
        row.storeIdNum,
        row.itemId,
        row.itemName,
        row.drinkName,
        row.resolvedTemperature,
        row.classificationMethod,
        row.quantity,
        row.orderCount,
        row.parentLineCount,
        row.parentNetSalesCents,
        row.modifierNetSalesCents,
      );
      const start = base + 1;
      return `(${Array.from({ length: 16 }, (_, i) => `$${start + i}`).join(",")})`;
    });
    await client.query(
      `INSERT INTO serving.dunn_hot_cold_weekly_item_v1 (
         refresh_run_id, rule_set_id, rule_snapshot_hash,
         source_max_ingested_at, week_start, store_id_num,
         item_id, item_name, drink_name, resolved_temperature,
         classification_method, quantity, order_count, parent_line_count,
         parent_net_sales_cents, modifier_net_sales_cents
       ) VALUES ${tuples.join(",")}`,
      values,
    );
  }
}

/**
 * The serving rows and publication pointer move together. A failed insert never
 * replaces the currently published week.
 */
export async function publishDunnHotColdWeek(input: {
  runId: number;
  ruleSetId: number;
  ruleSnapshotHash: string;
  weekStart: string;
  readiness: DunnHotColdSourceReadiness;
  rows: readonly DunnHotColdWeeklyAggregateRow[];
  metadata: Record<string, unknown>;
}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext('dunn_hot_cold'), hashtext($1)) AS locked`,
      [input.weekStart],
    );
    if (!lock.rows[0]?.locked) {
      throw new Error(`refresh already publishing week ${input.weekStart}`);
    }
    const current = await client.query<{
      data_through: string;
      extracted_at: string | null;
      rule_snapshot_hash: string;
    }>(
      `SELECT COALESCE(r.metadata->>'dataThrough', (p.week_start + 6)::text) AS data_through,
              COALESCE(r.metadata->'sourceSnapshot'->>'extractionStartedAt', r.metadata->'sourceSnapshot'->>'extractedAt') AS extracted_at,
              r.rule_snapshot_hash
         FROM public.dunn_hot_cold_week_publications p
         JOIN public.dunn_hot_cold_refresh_runs r ON r.id = p.refresh_run_id
        WHERE p.week_start = $1::date`,
      [input.weekStart],
    );
    const nextThrough =
      typeof input.metadata.dataThrough === "string"
        ? input.metadata.dataThrough
        : new Date(Date.parse(input.weekStart) + 6 * 86_400_000)
            .toISOString()
            .slice(0, 10);
    if (current.rows[0]?.data_through > nextThrough) {
      throw new Error(
        `Publication would reduce data coverage for week ${input.weekStart}`,
      );
    }
    const sourceSnapshot = input.metadata.sourceSnapshot as
      | { extractionStartedAt?: string; extractedAt?: string }
      | undefined;
    const extractionTime =
      sourceSnapshot?.extractionStartedAt ?? sourceSnapshot?.extractedAt;
    const previous = current.rows[0];
    if (
      previous?.data_through === nextThrough &&
      previous.rule_snapshot_hash === input.ruleSnapshotHash &&
      previous.extracted_at &&
      extractionTime &&
      Date.parse(previous.extracted_at) > Date.parse(extractionTime)
    ) {
      throw new Error(
        `Publication would replace a newer source snapshot for week ${input.weekStart}`,
      );
    }
    await insertRows(
      client,
      input.runId,
      input.ruleSetId,
      input.ruleSnapshotHash,
      input.readiness.sourceMaxIngestedAt,
      input.weekStart,
      input.rows,
    );
    const classified = input.rows
      .filter((row) => row.resolvedTemperature !== "unclassified")
      .reduce((total, row) => total + row.parentLineCount, 0);
    const unclassified = input.rows
      .filter((row) => row.resolvedTemperature === "unclassified")
      .reduce((total, row) => total + row.parentLineCount, 0);
    const completedRun = await client.query(
      `UPDATE public.dunn_hot_cold_refresh_runs
          SET status = 'succeeded',
              source_day_count = $2,
              source_row_count = $3,
              classified_row_count = $4,
              unclassified_row_count = $5,
              source_max_ingested_at = $6,
              metadata = $7::jsonb,
              finished_at = now()
        WHERE id = $1 AND status = 'running'`,
      [
        input.runId,
        input.readiness.sourceDayCount,
        input.readiness.sourceRowCount,
        classified,
        unclassified,
        input.readiness.sourceMaxIngestedAt,
        JSON.stringify(input.metadata),
      ],
    );
    if (completedRun.rowCount !== 1) {
      throw new Error(
        `Dunn hot/cold refresh run ${input.runId} is no longer running; publication refused`,
      );
    }
    await client.query(
      `INSERT INTO public.dunn_hot_cold_week_publications (
         week_start, refresh_run_id, rule_set_id, published_at
       ) VALUES ($1::date, $2, $3, now())
       ON CONFLICT (week_start) DO UPDATE SET
         refresh_run_id = EXCLUDED.refresh_run_id,
         rule_set_id = EXCLUDED.rule_set_id,
         published_at = EXCLUDED.published_at`,
      [input.weekStart, input.runId, input.ruleSetId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function clearStaleDunnHotColdRuns(): Promise<number> {
  const result = await pool.query(
    `UPDATE public.dunn_hot_cold_refresh_runs
        SET status = 'failed',
            error_code = 'stale_run',
            error_detail = 'Run exceeded the two-hour execution window',
            finished_at = now()
      WHERE status = 'running'
        AND started_at < now() - interval '2 hours'`,
  );
  return result.rowCount ?? 0;
}

export type DunnHotColdAggregateRow = Readonly<{
  key: string;
  label: string;
  hotQuantity: number;
  coldQuantity: number;
  unknownQuantity: number;
  hotNetSales: number;
  coldNetSales: number;
  unknownNetSales: number;
  classifiedLineCount: number;
  unclassifiedLineCount: number;
  mappingCoveragePercent: number;
}>;

export type DunnHotColdFiscalPeriod = Readonly<{
  periodKey: string;
  fiscalYear: number;
  periodNumber: number;
  quarterNumber: number;
  startDate: string;
  endDate: string;
  firstPublishedWeek: string;
  lastPublishedWeek: string;
  dataThrough: string;
  isComplete: boolean;
  generatedAt: string;
}>;

export function mapDunnHotColdAggregateRow(
  row: Record<string, unknown>,
  key: string,
  label: string,
): DunnHotColdAggregateRow {
  const value = (name: string) => Number(row[name] ?? 0);
  const classifiedLineCount = value("classified_line_count");
  const unclassifiedLineCount = value("unclassified_line_count");
  const totalLineCount = classifiedLineCount + unclassifiedLineCount;
  return {
    key,
    label,
    hotQuantity: value("hot_quantity"),
    coldQuantity: value("cold_quantity"),
    unknownQuantity: value("unknown_quantity"),
    hotNetSales: value("hot_net_sales_cents") / 100,
    coldNetSales: value("cold_net_sales_cents") / 100,
    unknownNetSales: value("unknown_net_sales_cents") / 100,
    classifiedLineCount,
    unclassifiedLineCount,
    mappingCoveragePercent:
      totalLineCount > 0
        ? Number(((classifiedLineCount / totalLineCount) * 100).toFixed(4))
        : 0,
  };
}

const AGG_SQL = `
  COALESCE(SUM(quantity) FILTER (WHERE resolved_temperature = 'hot'), 0) AS hot_quantity,
  COALESCE(SUM(quantity) FILTER (WHERE resolved_temperature = 'cold'), 0) AS cold_quantity,
  COALESCE(SUM(quantity) FILTER (WHERE resolved_temperature = 'unclassified'), 0) AS unknown_quantity,
  COALESCE(SUM(parent_net_sales_cents + modifier_net_sales_cents)
    FILTER (WHERE resolved_temperature = 'hot'), 0) AS hot_net_sales_cents,
  COALESCE(SUM(parent_net_sales_cents + modifier_net_sales_cents)
    FILTER (WHERE resolved_temperature = 'cold'), 0) AS cold_net_sales_cents,
  COALESCE(SUM(parent_net_sales_cents + modifier_net_sales_cents)
    FILTER (WHERE resolved_temperature = 'unclassified'), 0) AS unknown_net_sales_cents,
  COALESCE(SUM(parent_line_count)
    FILTER (WHERE resolved_temperature IN ('hot', 'cold')), 0) AS classified_line_count,
  COALESCE(SUM(parent_line_count)
    FILTER (WHERE resolved_temperature = 'unclassified'), 0) AS unclassified_line_count
`;

export type DunnHotColdPublicationSnapshot = Readonly<{
  weekStart: string;
  refreshRunId: string;
  generatedAt: string;
}>;

function publicationSnapshotJson(
  publications: readonly DunnHotColdPublicationSnapshot[],
): string {
  return JSON.stringify(
    publications.map((publication) => ({
      week_start: publication.weekStart,
      refresh_run_id: publication.refreshRunId,
      published_at: publication.generatedAt,
    })),
  );
}

function pinnedPublicationsSql(parameter: number): string {
  return `jsonb_to_recordset($${parameter}::jsonb) AS p(week_start date, refresh_run_id bigint, published_at timestamptz)`;
}

export async function listDunnHotColdAvailableWeeks(): Promise<
  Array<{
    weekStart: string;
    refreshRunId: string;
    generatedAt: string;
    dataThrough: string;
    isPartial: boolean;
  }>
> {
  const scope = getAccessScope("dunn_brothers");
  // Make the publication lookup indexable using this operation's stores. The
  // SQL predicate below still enforces each store's complete-week date bounds.
  const scopedIds = new Set(scope?.windows.map((window) => window.storeId));
  const storeNumbers = scope
    ? [
        ...new Set(
          getAccessExecution()!
            .loaded.stores.filter(
              (store) =>
                store.brandKey === "dunn_brothers" &&
                scopedIds.has(store.storeId) &&
                /^\d+$/.test(store.storeKey),
            )
            .map((store) => Number(store.storeKey))
            // The serving source uses PostgreSQL integer store identities.
            .filter(
              (number) =>
                Number.isSafeInteger(number) &&
                number > 0 &&
                number <= 2147483647,
            ),
        ),
      ]
    : undefined;
  const { rows } = await queryWithAccessScope<{
    week_start: string;
    refresh_run_id: string;
    published_at: string;
    data_through: string;
  }>(
    pool,
    "dunn_brothers",
    `SELECT p.week_start::text, p.refresh_run_id::text, p.published_at::text,
            COALESCE(r.metadata->>'dataThrough', (p.week_start + 6)::text) AS data_through
       FROM public.dunn_hot_cold_week_publications p
       JOIN public.dunn_hot_cold_refresh_runs r ON r.id = p.refresh_run_id
      WHERE ${
        scope === undefined
          ? "TRUE"
          : `EXISTS (
        SELECT 1 FROM serving.dunn_hot_cold_weekly_item_v1 f
        WHERE f.refresh_run_id = p.refresh_run_id
          AND f.store_id_num = ANY($1::int[])
          AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}
      )`
      }
      ORDER BY p.week_start DESC`,
    storeNumbers === undefined ? [] : [storeNumbers],
  );
  return rows.map((row) => ({
    weekStart: String(row.week_start).slice(0, 10),
    refreshRunId: String(row.refresh_run_id),
    generatedAt: new Date(row.published_at).toISOString(),
    dataThrough: row.data_through,
    isPartial:
      row.data_through <
      new Date(Date.parse(String(row.week_start).slice(0, 10)) + 6 * 86_400_000)
        .toISOString()
        .slice(0, 10),
  }));
}

export async function listDunnHotColdRefreshRuns(
  limit = 12,
): Promise<DunnHotColdRefreshRunSummary[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const { rows } = await pool.query<{
    id: string | number;
    week_start: string;
    week_end: string;
    trigger_type: DunnHotColdTriggerType;
    status: DunnHotColdRefreshRunSummary["status"];
    source_day_count: string | number | null;
    source_row_count: string | number | null;
    classified_row_count: string | number | null;
    unclassified_row_count: string | number | null;
    source_max_ingested_at: string | null;
    requested_by_user_id: string | number | null;
    error_code: string | null;
    error_detail: string | null;
    started_at: string;
    finished_at: string | null;
    published_at: string | null;
  }>(
    `SELECT r.id,
            r.week_start::text,
            r.week_end::text,
            r.trigger_type,
            r.status,
            r.source_day_count,
            r.source_row_count,
            r.classified_row_count,
            r.unclassified_row_count,
            r.source_max_ingested_at::text,
            r.requested_by_user_id,
            r.error_code,
            r.error_detail,
            r.started_at::text,
            r.finished_at::text,
            p.published_at::text
       FROM public.dunn_hot_cold_refresh_runs r
       LEFT JOIN public.dunn_hot_cold_week_publications p
         ON p.refresh_run_id = r.id
      ORDER BY r.started_at DESC, r.id DESC
      LIMIT $1`,
    [safeLimit],
  );
  const nullableNumber = (value: string | number | null): number | null =>
    value == null ? null : Number(value);
  const nullableDate = (value: string | null): string | null =>
    value ? new Date(value).toISOString() : null;
  return rows.map((row) => ({
    id: Number(row.id),
    weekStart: String(row.week_start).slice(0, 10),
    weekEnd: String(row.week_end).slice(0, 10),
    triggerType: row.trigger_type,
    status: row.status,
    sourceDayCount: nullableNumber(row.source_day_count),
    sourceRowCount: nullableNumber(row.source_row_count),
    classifiedRowCount: nullableNumber(row.classified_row_count),
    unclassifiedRowCount: nullableNumber(row.unclassified_row_count),
    sourceMaxIngestedAt: nullableDate(row.source_max_ingested_at),
    requestedByUserId: nullableNumber(row.requested_by_user_id),
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    startedAt: new Date(row.started_at).toISOString(),
    finishedAt: nullableDate(row.finished_at),
    publishedAt: nullableDate(row.published_at),
  }));
}

export async function listDunnHotColdFiscalWeekOptions(
  weekStarts: readonly string[],
): Promise<DunnHotColdFiscalWeekOption[]> {
  if (weekStarts.length === 0) return [];
  const { rows } = await pool.query<{
    week_start: string;
    week_end: string;
    fiscal_year: string | number;
    period_number: string | number;
    week_number: string | number;
  }>(
    `SELECT requested.week_start::text,
            (requested.week_start + 6)::text AS week_end,
            fp.fiscal_year,
            fp.period_number,
            ((requested.week_start - fp.start_date) / 7 + 1) AS week_number
       FROM unnest($1::date[]) AS requested(week_start)
       JOIN public.fiscal_periods fp
         ON fp.brand_key = 'dunn_brothers'
        AND requested.week_start BETWEEN fp.start_date AND fp.end_date
      ORDER BY requested.week_start DESC`,
    [[...weekStarts]],
  );
  return rows.map((row) => ({
    weekStart: String(row.week_start).slice(0, 10),
    weekEnd: String(row.week_end).slice(0, 10),
    fiscalYear: Number(row.fiscal_year),
    periodNumber: Number(row.period_number),
    weekNumber: Number(row.week_number),
  }));
}

/**
 * Returns target weeks that have not been published with the currently
 * published rule set since this schedule boundary. The database check makes a
 * scheduler restart safe: already completed work is skipped, while an outage
 * during the scheduled minute is caught up later.
 */
export async function listDunnHotColdWeeksNeedingScheduledRefresh(input: {
  weekStarts: readonly string[];
  scheduleDate: string;
  dataThrough?: string;
}): Promise<string[]> {
  if (input.weekStarts.length === 0) return [];
  const { rows } = await pool.query<{ week_start: string }>(
    `SELECT requested.week_start::text
       FROM unnest($1::date[]) AS requested(week_start)
      WHERE NOT EXISTS (
        SELECT 1
          FROM public.dunn_hot_cold_week_publications p
          JOIN public.dunn_hot_cold_rule_sets rules
            ON rules.id = p.rule_set_id
           AND rules.status = 'published'
          JOIN public.dunn_hot_cold_refresh_runs run
            ON run.id = p.refresh_run_id
           AND run.status = 'succeeded'
           AND run.rule_set_id = rules.id
           AND run.rule_snapshot_hash = rules.content_hash
         WHERE p.week_start = requested.week_start
           AND COALESCE((run.metadata->>'dataThrough')::date, p.week_start + 6)
               >= LEAST(requested.week_start + 6, $3::date)
           AND p.published_at >= (
             ($2::date + time '06:00') AT TIME ZONE 'America/Chicago'
           )
      )
      ORDER BY requested.week_start DESC`,
    [
      input.weekStarts,
      input.scheduleDate,
      input.dataThrough ?? input.scheduleDate,
    ],
  );
  return rows.map((row) => String(row.week_start).slice(0, 10));
}

/**
 * Holds a Postgres session advisory lock while a scheduled refresh runs. This
 * prevents multiple backend replicas from running the same schedule occurrence
 * after they both observe it as due.
 */
export async function withDunnHotColdScheduleLock<T>(
  scheduleDate: string,
  weekStart: string,
  work: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const client = await pool.connect();
  const lockKey = `${scheduleDate}|${weekStart}`;
  let acquired = false;
  try {
    const result = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(
         hashtext('dunn_hot_cold_schedule'), hashtext($1)
       ) AS locked`,
      [lockKey],
    );
    acquired = result.rows[0]?.locked === true;
    if (!acquired) return { acquired: false };
    return { acquired: true, value: await work() };
  } finally {
    try {
      if (acquired) {
        await client.query(
          `SELECT pg_advisory_unlock(
             hashtext('dunn_hot_cold_schedule'), hashtext($1)
           )`,
          [lockKey],
        );
      }
    } finally {
      client.release();
    }
  }
}

export async function getDunnHotColdAnalysisData(input: {
  storeIds: number[];
  publications: readonly DunnHotColdPublicationSnapshot[];
  selectionStartWeek: string;
  selectionEndWeek: string;
  selectedWeekCutoff: string;
  windowStart: string;
  windowEnd: string;
}): Promise<{
  totals: DunnHotColdAggregateRow;
  weeks: DunnHotColdAggregateRow[];
  periods: DunnHotColdAggregateRow[];
  items: DunnHotColdAggregateRow[];
  stores: DunnHotColdAggregateRow[];
}> {
  const snapshot = publicationSnapshotJson(input.publications);
  const selectionParams = [
    input.storeIds,
    input.selectionStartWeek,
    input.selectionEndWeek,
    snapshot,
  ];
  const windowParams = [
    input.storeIds,
    input.windowStart,
    input.windowEnd,
    snapshot,
  ];
  const [totalsResult, weeksResult, periodsResult, itemsResult, storesResult] =
    await Promise.all([
      queryWithAccessScope<Record<string, unknown>>(
        pool,
        "dunn_brothers",
        `SELECT ${AGG_SQL}
           FROM ${pinnedPublicationsSql(4)}
           JOIN serving.dunn_hot_cold_weekly_item_v1 f ON f.refresh_run_id = p.refresh_run_id
          WHERE p.week_start BETWEEN $2::date AND $3::date
            AND f.store_id_num = ANY($1::int[])
            AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}`,
        selectionParams,
      ),
      queryWithAccessScope<Record<string, unknown>>(
        pool,
        "dunn_brothers",
        `SELECT p.week_start::text AS key, p.week_start::text AS label, ${AGG_SQL}
           FROM ${pinnedPublicationsSql(4)}
           JOIN serving.dunn_hot_cold_weekly_item_v1 f ON f.refresh_run_id = p.refresh_run_id
          WHERE p.week_start BETWEEN $2::date AND $3::date
            AND f.store_id_num = ANY($1::int[])
            AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}
          GROUP BY p.week_start ORDER BY p.week_start`,
        windowParams,
      ),
      queryWithAccessScope<Record<string, unknown>>(
        pool,
        "dunn_brothers",
        `SELECT fp.fiscal_year::text || '-P' || fp.period_number::text AS key,
                'P' || fp.period_number::text AS label,
                ${AGG_SQL}
           FROM ${pinnedPublicationsSql(3)}
           JOIN serving.dunn_hot_cold_weekly_item_v1 f ON f.refresh_run_id = p.refresh_run_id
           JOIN public.fiscal_periods fp
             ON fp.brand_key = 'dunn_brothers'
            AND p.week_start BETWEEN fp.start_date AND fp.end_date
          WHERE p.week_start <= $2::date
            AND f.store_id_num = ANY($1::int[])
            AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}
          GROUP BY fp.fiscal_year, fp.period_number
          ORDER BY fp.period_number`,
        [input.storeIds, input.selectedWeekCutoff, snapshot],
      ),
      queryWithAccessScope<Record<string, unknown>>(
        pool,
        "dunn_brothers",
        `SELECT f.item_id || '|' || f.item_name AS key,
                -- Prefer the reviewed human mapping label; fall back to the
                -- exact POS button name for unmapped review candidates.
                COALESCE(max(f.drink_name), max(f.item_name)) AS label,
                ${AGG_SQL}
           FROM ${pinnedPublicationsSql(4)}
           JOIN serving.dunn_hot_cold_weekly_item_v1 f ON f.refresh_run_id = p.refresh_run_id
          WHERE p.week_start BETWEEN $2::date AND $3::date
            AND f.store_id_num = ANY($1::int[])
            AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}
          GROUP BY f.item_id, f.item_name
          ORDER BY abs(COALESCE(SUM(f.quantity), 0)) DESC, label`,
        selectionParams,
      ),
      queryWithAccessScope<Record<string, unknown>>(
        pool,
        "dunn_brothers",
        `SELECT f.store_id_num::text AS key,
                COALESCE(NULLIF(max(s.display_name), ''), f.store_id_num::text) AS label,
                ${AGG_SQL}
           FROM ${pinnedPublicationsSql(4)}
           JOIN serving.dunn_hot_cold_weekly_item_v1 f ON f.refresh_run_id = p.refresh_run_id
           LEFT JOIN public.stores s
             ON s.brand_key = 'dunn_brothers'
            AND s.store_key ~ '^[0-9]+$'
            AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = f.store_id_num
          WHERE p.week_start BETWEEN $2::date AND $3::date
            AND f.store_id_num = ANY($1::int[])
            AND ${postgresAccessPredicate({ store: "f.store_id_num", identity: "number", date: "p.week_start", endDateExclusive: "p.week_start + 7" })}
          GROUP BY f.store_id_num
          ORDER BY label`,
        selectionParams,
      ),
    ]);
  const map = (rows: Record<string, unknown>[]) =>
    rows.map((row) =>
      mapDunnHotColdAggregateRow(row, String(row.key), String(row.label)),
    );
  return {
    totals: mapDunnHotColdAggregateRow(
      totalsResult.rows[0] ?? {},
      input.selectionStartWeek,
      input.selectionStartWeek,
    ),
    weeks: map(weeksResult.rows),
    periods: map(periodsResult.rows),
    items: map(itemsResult.rows),
    stores: map(storesResult.rows),
  };
}

export async function listDunnHotColdFiscalPeriods(
  publications: readonly DunnHotColdPublicationSnapshot[],
): Promise<DunnHotColdFiscalPeriod[]> {
  const { rows } = await pool.query<{
    fiscal_year: number | string;
    period_number: number | string;
    quarter_number: number | string;
    start_date: string;
    end_date: string;
    first_published_week: string;
    last_published_week: string;
    data_through: string;
    is_complete: boolean;
    generated_at: string;
  }>(
    `SELECT fp.fiscal_year,
            fp.period_number,
            fp.quarter_number,
            fp.start_date::text,
            fp.end_date::text,
            min(p.week_start)::text AS first_published_week,
            max(p.week_start)::text AS last_published_week,
            max(COALESCE((r.metadata->>'dataThrough')::date, p.week_start + 6))::text AS data_through,
            (
              min(p.week_start) = fp.start_date
              AND max(COALESCE((r.metadata->>'dataThrough')::date, p.week_start + 6)) >= fp.end_date
              AND count(*) = ((fp.end_date - fp.start_date + 1) / 7)
              AND bool_and(COALESCE((r.metadata->>'dataThrough')::date, p.week_start + 6) >= p.week_start + 6)
            ) AS is_complete,
            max(p.published_at)::text AS generated_at
       FROM public.fiscal_periods fp
       JOIN ${pinnedPublicationsSql(1)}
         ON p.week_start BETWEEN fp.start_date AND fp.end_date
       JOIN public.dunn_hot_cold_refresh_runs r ON r.id = p.refresh_run_id
      WHERE fp.brand_key = 'dunn_brothers'
      GROUP BY fp.fiscal_year, fp.period_number, fp.quarter_number,
               fp.start_date, fp.end_date
      ORDER BY fp.fiscal_year DESC, fp.period_number DESC`,
    [publicationSnapshotJson(publications)],
  );
  return rows.map((row) => ({
    periodKey: `${Number(row.fiscal_year)}-P${Number(row.period_number)}`,
    fiscalYear: Number(row.fiscal_year),
    periodNumber: Number(row.period_number),
    quarterNumber: Number(row.quarter_number),
    startDate: String(row.start_date).slice(0, 10),
    endDate: String(row.end_date).slice(0, 10),
    firstPublishedWeek: String(row.first_published_week).slice(0, 10),
    lastPublishedWeek: String(row.last_published_week).slice(0, 10),
    dataThrough: String(row.data_through).slice(0, 10),
    isComplete: Boolean(row.is_complete),
    generatedAt: String(row.generated_at),
  }));
}

export async function listDunnHotColdStores(
  storeIds: number[],
): Promise<Array<{ storeId: number; storeName: string }>> {
  const { rows } = await queryWithAccessScope<{
    store_id: number;
    store_name: string;
  }>(
    pool,
    "dunn_brothers",
    `SELECT COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int AS store_id,
            COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name
       FROM public.stores s
      WHERE s.brand_key = 'dunn_brothers'
        AND ${postgresAccessPredicate({ store: "s.id" })}
        AND (s.is_active = true OR ${Boolean(getAccessExecution())})
        AND s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($1::int[])
      ORDER BY store_name`,
    [storeIds],
  );
  return rows.map((row) => ({
    storeId: Number(row.store_id),
    storeName: row.store_name,
  }));
}
