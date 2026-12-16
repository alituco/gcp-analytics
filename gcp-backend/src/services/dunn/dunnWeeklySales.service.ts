import { getAccessExecution } from "../accessV2/runtime";
import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../accessV2/sqlScope";
import { pool } from "../../config/db";
import { dunnDailySourceSql } from "./dunnSalesSources";

const BRAND_KEY = "dunn_brothers";
const REPORT_TIMEZONE = "America/Los_Angeles";

export interface DunnWeeklyPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number;
  traffic: number;
  salesGrowthPercent: number;
}

export interface DunnWeeklyStore {
  storeId: string;
  storeName: string;
  type: "corporate" | "franchise";
  franchisee_name: string | null;
  region: string;
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  lastYearWeeklySales: number;
  yesterdaySales: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  yesterdayTraffic: number;
  trafficChangePercent: number;
  isComp: boolean;
  tags: string[];
  weeklyHistory: DunnWeeklyPoint[];
}

export interface DunnWeeklySummaryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  weeklyData: DunnWeeklyPoint[];
}

export interface DunnWeeklyStoresResponse {
  brand: string;
  weekStart: string;
  weekEnd: string;
  stores: DunnWeeklyStore[];
}

export interface DunnWeeklyChannelDatum {
  revCenterId: string;
  channel: string;
  netSales: number;
  checkCount: number;
  pct: number;
}

export interface DunnWeeklyChannelMixResponse {
  brand: string;
  asOf: string;
  weeks: number;
  start: string;
  channels: DunnWeeklyChannelDatum[];
}

export interface DunnStoreWeeklyHistoryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  store: DunnWeeklyStore;
}

type DailyMetrics = {
  netSalesCents: number;
  grossSalesCents: number;
  taxesCents: number;
  checkCount: number;
};

type WeeklyStoreAggRow = {
  storeId: string;
  storeName: string;
  franchiseeName: string | null;
  reportGroup: string | null;
  isComp: boolean;
  tags: string[];
  curNetSalesCents: number;
  yesterdayNetSalesCents: number;
  curCheckCount: number;
  yesterdayCheckCount: number;
  lyNetSalesCents: number;
  lyCheckCount: number;
};

const WEEK_LABEL_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function c2d(cents: number): number {
  return round2(cents / 100);
}

function pctChange(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function toYMD(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return toYMD(date);
}

function shiftWeeks(ymd: string, weeks: number): string {
  return addDays(ymd, weeks * 7);
}

function clampWeeks(value: number | undefined, fallback = 12): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(52, Math.trunc(value as number)));
}

function storeIdsParam(storeIds?: number[]): number[] | null {
  if (storeIds === undefined) return null;
  return [...new Set(storeIds.filter((id) => Number.isFinite(id) && id > 0))];
}

function hasExplicitEmptyStoreScope(storeIds?: number[]): boolean {
  return Array.isArray(storeIds) && storeIds.length === 0;
}

function formatWeekLabel(weekStart: string): string {
  return WEEK_LABEL_FORMATTER.format(new Date(`${weekStart}T00:00:00Z`));
}

function resolveCurrentWeekWindow(asOf: string) {
  const weekStart = addDays(asOf, -6);
  return {
    weekStart,
    weekEnd: asOf,
    lyWeekStart: shiftWeeks(weekStart, -52),
    lyWeekEnd: shiftWeeks(asOf, -52),
  };
}

function resolveLookbackWindow(asOf: string, weeks: number) {
  const startDate = addDays(asOf, -(weeks * 7 - 1));
  return {
    startDate,
    endDate: asOf,
    lyStartDate: shiftWeeks(startDate, -52),
  };
}

function salesBandFromWeeklySales(sales: number): string {
  if (sales < 25_000) return "$0-25K";
  if (sales < 50_000) return "$25K-50K";
  if (sales < 75_000) return "$50K-75K";
  return "$75K+";
}

const SALES_QUARTILES = [
  "Q1 - Top 25% LY Sales",
  "Q2 - 50-75% LY Sales",
  "Q3 - 25-50% LY Sales",
  "Q4 - Bottom 25% LY Sales",
] as const;

function buildLastYearSalesQuartileMap(
  rows: WeeklyStoreAggRow[],
): Map<string, string> {
  const ranked = [...rows].sort(
    (left, right) => right.lyNetSalesCents - left.lyNetSalesCents,
  );
  const result = new Map<string, string>();
  ranked.forEach((row, rank) => {
    const index = Math.min(
      SALES_QUARTILES.length - 1,
      Math.floor((rank * SALES_QUARTILES.length) / ranked.length),
    );
    result.set(row.storeId, SALES_QUARTILES[index]);
  });
  return result;
}

function reportGroupLabel(reportGroup: string | null): string {
  if (reportGroup === "corporate") return "Corporate";
  if (reportGroup === "zone_1") return "Zone 1";
  if (reportGroup === "zone_2") return "Zone 2";
  return "Unassigned";
}

function shouldIncludeWeeklyStore(
  row: Pick<
    WeeklyStoreAggRow,
    | "reportGroup"
    | "curNetSalesCents"
    | "lyNetSalesCents"
    | "curCheckCount"
    | "lyCheckCount"
  >,
): boolean {
  const hasAssignedReportGroup =
    row.reportGroup === "corporate" ||
    row.reportGroup === "zone_1" ||
    row.reportGroup === "zone_2";
  const hasCurrentOrPriorYearActivity =
    row.curNetSalesCents !== 0 ||
    row.lyNetSalesCents !== 0 ||
    row.curCheckCount !== 0 ||
    row.lyCheckCount !== 0;
  return hasAssignedReportGroup && hasCurrentOrPriorYearActivity;
}

async function resolveLatestBusinessDate(storeIds?: number[]): Promise<string> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    `
      SELECT max(d.business_date)::text AS as_of
      FROM ${dunnDailySourceSql("weekly")} d
      JOIN public.stores s
        ON s.id = d.store_id
       AND s.brand_key = d.brand_key
      WHERE d.brand_key = $1
    AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
        AND d.business_date <= (
          (now() AT TIME ZONE $2)::date - INTERVAL '1 day'
        )::date
        AND (
          $3::int[] IS NULL
          OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($3::int[])
        )
    `,
    [BRAND_KEY, REPORT_TIMEZONE, storeIdsParam(storeIds)],
  );
  const asOf = rows[0]?.as_of as string | null | undefined;
  if (!asOf) throw new Error("No Dunn report data available to resolve asOf");
  return asOf;
}

async function resolveWeeklyAsOf(
  explicitAsOf: string | undefined,
  storeIds?: number[],
): Promise<string> {
  if (explicitAsOf) return explicitAsOf;
  return resolveLatestBusinessDate(storeIds);
}

async function queryDailyMetrics(
  startDate: string,
  endDate: string,
  storeIds?: number[],
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    `
      SELECT
        d.business_date::text AS busi_date,
        round(COALESCE(sum(d.net_sales), 0) * 100)::bigint AS net_sales_cents,
        round(COALESCE(sum(d.gross_sales), 0) * 100)::bigint AS gross_sales_cents,
        round(COALESCE(sum(d.tax), 0) * 100)::bigint AS taxes_cents,
        COALESCE(sum(d.trans_count), 0)::bigint AS check_count
      FROM ${dunnDailySourceSql("weekly")} d
      JOIN public.stores s
        ON s.id = d.store_id
       AND s.brand_key = d.brand_key
      WHERE d.brand_key = $1
    AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
        AND d.business_date BETWEEN $2::date AND $3::date
        AND (
          $4::int[] IS NULL
          OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
        )
      GROUP BY d.business_date
      ORDER BY d.business_date
    `,
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return rows as Array<Record<string, unknown>>;
}

function buildDailyMetricsMap(
  rows: Array<Record<string, unknown>>,
): Map<string, DailyMetrics> {
  const result = new Map<string, DailyMetrics>();
  for (const row of rows) {
    const date = String(row.busi_date ?? "").trim();
    if (!date) continue;
    result.set(date, {
      netSalesCents: num(row.net_sales_cents),
      grossSalesCents: num(row.gross_sales_cents),
      taxesCents: num(row.taxes_cents),
      checkCount: num(row.check_count),
    });
  }
  return result;
}

function sumDailyMetrics(
  byDate: Map<string, DailyMetrics>,
  startDate: string,
  endDate: string,
): DailyMetrics {
  const totals: DailyMetrics = {
    netSalesCents: 0,
    grossSalesCents: 0,
    taxesCents: 0,
    checkCount: 0,
  };
  for (let date = startDate; date <= endDate; date = addDays(date, 1)) {
    const row = byDate.get(date);
    if (!row) continue;
    totals.netSalesCents += row.netSalesCents;
    totals.grossSalesCents += row.grossSalesCents;
    totals.taxesCents += row.taxesCents;
    totals.checkCount += row.checkCount;
  }
  return totals;
}

function buildWeeklyPoints(input: {
  asOf: string;
  weeks: number;
  byDate: Map<string, DailyMetrics>;
}): DunnWeeklyPoint[] {
  const points: DunnWeeklyPoint[] = [];
  for (let bucket = input.weeks - 1; bucket >= 0; bucket -= 1) {
    const weekEnd = addDays(input.asOf, -bucket * 7);
    const weekStart = addDays(weekEnd, -6);
    const current = sumDailyMetrics(input.byDate, weekStart, weekEnd);
    const lastYear = sumDailyMetrics(
      input.byDate,
      shiftWeeks(weekStart, -52),
      shiftWeeks(weekEnd, -52),
    );
    points.push({
      week: weekStart,
      weekLabel: formatWeekLabel(weekStart),
      sales: c2d(current.netSalesCents),
      grossSales: c2d(current.grossSalesCents),
      tax: c2d(current.taxesCents),
      traffic: current.checkCount,
      salesGrowthPercent: pctChange(
        current.netSalesCents,
        lastYear.netSalesCents,
      ),
    });
  }
  return points;
}

async function queryWeeklyStoreAgg(input: {
  weekStart: string;
  weekEnd: string;
  lyWeekStart: string;
  lyWeekEnd: string;
  storeIds?: number[];
}): Promise<WeeklyStoreAggRow[]> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    `
      SELECT
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
        COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
        f.name AS franchisee_name,
        groups.report_group,
        s.comp AS is_comp,
        COALESCE(profile.tags, ARRAY[]::text[]) AS tags,
        round(COALESCE(sum(d.net_sales) FILTER (
          WHERE d.business_date BETWEEN $2::date AND $3::date
        ), 0) * 100)::bigint AS cur_net_sales_cents,
        round(COALESCE(sum(d.net_sales) FILTER (
          WHERE d.business_date = ($3::date - INTERVAL '1 day')::date
        ), 0) * 100)::bigint AS yesterday_net_sales_cents,
        COALESCE(sum(d.trans_count) FILTER (
          WHERE d.business_date BETWEEN $2::date AND $3::date
        ), 0)::bigint AS cur_check_count,
        COALESCE(sum(d.trans_count) FILTER (
          WHERE d.business_date = ($3::date - INTERVAL '1 day')::date
        ), 0)::bigint AS yesterday_check_count,
        round(COALESCE(sum(d.net_sales) FILTER (
          WHERE d.business_date BETWEEN $4::date AND $5::date
        ), 0) * 100)::bigint AS ly_net_sales_cents,
        COALESCE(sum(d.trans_count) FILTER (
          WHERE d.business_date BETWEEN $4::date AND $5::date
        ), 0)::bigint AS ly_check_count
      FROM public.stores s
      LEFT JOIN public.franchisees f
        ON f.id = s.owner_franchisee_id
      LEFT JOIN public.store_site_profile profile
        ON profile.store_id = s.id
      LEFT JOIN public.dunn_daily_report_store_groups groups
        ON groups.store_id = s.id
       AND groups.brand_key = s.brand_key
      LEFT JOIN ${dunnDailySourceSql("weekly")} d
        ON d.store_id = s.id
       AND d.brand_key = s.brand_key
       AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
       AND (
         d.business_date BETWEEN $2::date AND $3::date
         OR d.business_date BETWEEN $4::date AND $5::date
       )
      WHERE s.brand_key = $1
        AND ${postgresAccessPredicate({ store: "s.id" })}
        AND (s.is_active = true OR ${Boolean(getAccessExecution())})
        AND s.store_key ~ '^[0-9]+$'
        AND (
          $6::int[] IS NULL
          OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($6::int[])
        )
      GROUP BY
        s.store_key,
        s.display_name,
        f.name,
        groups.report_group,
        groups.display_order,
        s.comp,
        profile.tags
      ORDER BY
        CASE groups.report_group
          WHEN 'corporate' THEN 1
          WHEN 'zone_1' THEN 2
          WHEN 'zone_2' THEN 3
          ELSE 4
        END,
        groups.display_order NULLS LAST,
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    `,
    [
      BRAND_KEY,
      input.weekStart,
      input.weekEnd,
      input.lyWeekStart,
      input.lyWeekEnd,
      storeIdsParam(input.storeIds),
    ],
  );

  return (rows as Array<Record<string, unknown>>).map((row) => ({
    storeId: String(row.store_id ?? ""),
    storeName: String(row.store_name ?? row.store_id ?? ""),
    franchiseeName:
      typeof row.franchisee_name === "string" && row.franchisee_name.trim()
        ? row.franchisee_name.trim()
        : null,
    reportGroup: typeof row.report_group === "string" ? row.report_group : null,
    isComp: row.is_comp === true || String(row.is_comp).toLowerCase() === "t",
    tags: Array.isArray(row.tags)
      ? row.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    curNetSalesCents: num(row.cur_net_sales_cents),
    yesterdayNetSalesCents: num(row.yesterday_net_sales_cents),
    curCheckCount: num(row.cur_check_count),
    yesterdayCheckCount: num(row.yesterday_check_count),
    lyNetSalesCents: num(row.ly_net_sales_cents),
    lyCheckCount: num(row.ly_check_count),
  }));
}

function mapWeeklyStore(
  row: WeeklyStoreAggRow,
  salesBand?: string,
): DunnWeeklyStore {
  const weeklySales = c2d(row.curNetSalesCents);
  const region = reportGroupLabel(row.reportGroup);
  return {
    storeId: row.storeId,
    storeName: row.storeName,
    type: row.reportGroup === "corporate" ? "corporate" : "franchise",
    franchisee_name: row.franchiseeName,
    region,
    salesBand: salesBand ?? salesBandFromWeeklySales(weeklySales),
    geography: region,
    state: "",
    city: "",
    latitude: 0,
    longitude: 0,
    weeklySales,
    lastYearWeeklySales: c2d(row.lyNetSalesCents),
    yesterdaySales: c2d(row.yesterdayNetSalesCents),
    salesChangePercent: pctChange(row.curNetSalesCents, row.lyNetSalesCents),
    weeklyTraffic: row.curCheckCount,
    yesterdayTraffic: row.yesterdayCheckCount,
    trafficChangePercent: pctChange(row.curCheckCount, row.lyCheckCount),
    isComp: row.isComp,
    tags: row.tags,
    weeklyHistory: [],
  };
}

export async function getDunnWeeklySummary(input: {
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<DunnWeeklySummaryResponse> {
  const weeks = clampWeeks(input.weeks);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const emptyMap = new Map<string, DailyMetrics>();
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return {
      brand: BRAND_KEY,
      asOf,
      weeks,
      weeklyData: buildWeeklyPoints({ asOf, weeks, byDate: emptyMap }),
    };
  }

  const window = resolveLookbackWindow(asOf, weeks);
  const rows = await queryDailyMetrics(
    window.lyStartDate,
    window.endDate,
    input.storeIds,
  );
  return {
    brand: BRAND_KEY,
    asOf,
    weeks,
    weeklyData: buildWeeklyPoints({
      asOf,
      weeks,
      byDate: buildDailyMetricsMap(rows),
    }),
  };
}

export async function getDunnWeeklyStores(input: {
  asOf?: string;
  storeIds?: number[];
}): Promise<DunnWeeklyStoresResponse> {
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const window = resolveCurrentWeekWindow(asOf);
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return {
      brand: BRAND_KEY,
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      stores: [],
    };
  }

  const rows = await queryWeeklyStoreAgg({
    ...window,
    storeIds: input.storeIds,
  });
  const activeRows = rows.filter(shouldIncludeWeeklyStore);
  const quartiles = buildLastYearSalesQuartileMap(activeRows);
  return {
    brand: BRAND_KEY,
    weekStart: window.weekStart,
    weekEnd: window.weekEnd,
    stores: activeRows.map((row) =>
      mapWeeklyStore(row, quartiles.get(row.storeId)),
    ),
  };
}

function weeklyChannelMixSql(): string {
  return `
    WITH channel_rows AS (
      SELECT
        channel.business_date,
        channel.store_id,
        COALESCE(NULLIF(channel.rev_center_id, ''), 'Unknown') AS rev_center_id,
        channel.net_sales_cents,
        channel.check_count
      FROM serving.fact_store_day_channel channel
      JOIN public.stores s
        ON s.id = channel.store_id
       AND s.brand_key = channel.brand_key
      WHERE channel.brand_key = $1
    AND ${postgresAccessPredicate({ store: "channel.store_id", date: "channel.business_date" })}
        AND channel.business_date BETWEEN $2::date AND $3::date
        AND (
          $4::int[] IS NULL
          OR (
            s.store_key ~ '^[0-9]+$'
            AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM serving.dunn_qu_store_hour_rev_center_v1 qu
          WHERE qu.brand_key = channel.brand_key
            AND qu.business_date = channel.business_date
            AND qu.store_id = channel.store_id
        )

      UNION ALL

      SELECT
        qu.business_date,
        qu.store_id,
        CASE
          WHEN NULLIF(qu.rev_center_id, '') IS NOT NULL THEN qu.rev_center_id
          WHEN lower(trim(qu.source_order_channel)) = 'web'
            AND lower(regexp_replace(trim(qu.source_order_type), '[^a-zA-Z]+', '', 'g')) = 'takeout'
            THEN 'qu_web_take_out'
          ELSE 'Unknown'
        END AS rev_center_id,
        qu.net_sales_cents,
        qu.check_count
      FROM serving.dunn_qu_store_hour_rev_center_v1 qu
      JOIN public.stores s
        ON s.id = qu.store_id
       AND s.brand_key = qu.brand_key
      WHERE qu.brand_key = $1
    AND ${postgresAccessPredicate({ store: "qu.store_id", date: "qu.business_date" })}
        AND qu.business_date BETWEEN $2::date AND $3::date
        AND (
          $4::int[] IS NULL
          OR (
            s.store_key ~ '^[0-9]+$'
            AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
          )
        )
    )
    SELECT
      rev_center_id,
      COALESCE(sum(net_sales_cents), 0)::bigint AS net_sales_cents,
      COALESCE(sum(check_count), 0)::bigint AS check_count
    FROM channel_rows
    GROUP BY rev_center_id
    ORDER BY net_sales_cents DESC
  `;
}

function mapWeeklyChannelRows(
  rows: Array<Record<string, unknown>>,
): DunnWeeklyChannelDatum[] {
  const totalCents = rows.reduce(
    (total, row) => total + num(row.net_sales_cents),
    0,
  );
  if (totalCents === 0) return [];

  return rows.map((row) => {
    const revCenterId = String(row.rev_center_id ?? "Unknown");
    const netSalesCents = num(row.net_sales_cents);
    return {
      revCenterId,
      channel: revCenterId,
      netSales: c2d(netSalesCents),
      checkCount: num(row.check_count),
      pct: Math.round((netSalesCents / totalCents) * 1000) / 10,
    };
  });
}

export async function getDunnWeeklyChannelMix(input: {
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<DunnWeeklyChannelMixResponse> {
  const weeks = clampWeeks(input.weeks);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const start = addDays(asOf, -(weeks * 7 - 1));
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return { brand: BRAND_KEY, asOf, weeks, start, channels: [] };
  }

  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    weeklyChannelMixSql(),
    [BRAND_KEY, start, asOf, storeIdsParam(input.storeIds)],
  );
  const channels = mapWeeklyChannelRows(rows as Array<Record<string, unknown>>);
  return { brand: BRAND_KEY, asOf, weeks, start, channels };
}

export const dunnWeeklySalesTestUtils = {
  mapWeeklyChannelRows,
  shouldIncludeWeeklyStore,
  weeklyChannelMixSql,
};

export async function getDunnStoreWeeklyHistory(input: {
  storeId: number;
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<DunnStoreWeeklyHistoryResponse | null> {
  const weeks = clampWeeks(input.weeks);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  if (hasExplicitEmptyStoreScope(input.storeIds)) return null;

  const currentWindow = resolveCurrentWeekWindow(asOf);
  const rows = await queryWeeklyStoreAgg({
    ...currentWindow,
    storeIds: input.storeIds,
  });
  const storeRow = rows.find((row) => num(row.storeId) === input.storeId);
  if (!storeRow) return null;

  const activeRows = rows.filter(
    (row) =>
      row.curNetSalesCents !== 0 ||
      row.lyNetSalesCents !== 0 ||
      row.curCheckCount !== 0 ||
      row.lyCheckCount !== 0,
  );
  const quartiles = buildLastYearSalesQuartileMap(activeRows);
  const lookback = resolveLookbackWindow(asOf, weeks);
  const dailyRows = await queryDailyMetrics(
    lookback.lyStartDate,
    lookback.endDate,
    [input.storeId],
  );

  return {
    brand: BRAND_KEY,
    asOf,
    weeks,
    store: {
      ...mapWeeklyStore(storeRow, quartiles.get(storeRow.storeId)),
      weeklyHistory: buildWeeklyPoints({
        asOf,
        weeks,
        byDate: buildDailyMetricsMap(dailyRows),
      }),
    },
  };
}
