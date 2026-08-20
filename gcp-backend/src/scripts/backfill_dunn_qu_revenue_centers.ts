import "dotenv/config";

import type { PoolClient } from "pg";

import { pool } from "../config/db";
import { runAthenaQuery } from "../services/athena/athena.service";

const BRAND_KEY = "dunn_brothers";
const SOURCE_DATASET = "qu_legacy";
const EXTRACTION_VERSION = "qu_selected_order_type_v1";
const TARGET_TABLE = "serving.dunn_qu_store_hour_rev_center_v1";
const DEFAULT_START_DATE = "2025-01-01";
const DEFAULT_END_DATE = "2025-12-31";
const BATCH_SIZE = 500;

type CliOptions = {
  startDate: string;
  endDate: string;
  dryRun: boolean;
};

type SourceSummary = {
  totalSourceRows: number;
  eligibleSourceRows: number;
  uniqueEligibleKeys: number;
  checkCount: number;
  guestCount: number;
  netSalesCents: number;
  grossSalesCents: number;
  taxesCents: number;
  discountsCents: number;
  tipsCents: number;
  totalCents: number;
  missingCheckTimestamps: number;
};

type AggregateRow = {
  sourceStoreId: number;
  storeName: string;
  businessDate: string;
  hourOfDay: number;
  revenueCenterKey: string;
  revCenterId: string | null;
  revCenterName: string;
  sourceOrderChannel: string;
  sourceOrderType: string;
  mappingMethod: "direct_channel" | "qu_order_type" | "unresolved";
  sourceCheckRows: number;
  checkCount: number;
  guestCount: number;
  netSalesCents: number;
  grossSalesCents: number;
  taxesCents: number;
  discountsCents: number;
  tipsCents: number;
  totalCents: number;
};

type LoadRow = AggregateRow & {
  storeId: number;
};

type MetricTotals = {
  sourceCheckRows: number;
  checkCount: number;
  guestCount: number;
  netSalesCents: number;
  grossSalesCents: number;
  taxesCents: number;
  discountsCents: number;
  tipsCents: number;
  totalCents: number;
};

type SourceDailyRow = MetricTotals & {
  sourceStoreId: number;
  businessDate: string;
};

function parseArgs(argv: string[]): CliOptions {
  let startDate = DEFAULT_START_DATE;
  let endDate = DEFAULT_END_DATE;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--start-date" || arg === "--end-date") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a YYYY-MM-DD value`);
      if (arg === "--start-date") startDate = value;
      else endDate = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--start-date=")) {
      startDate = arg.slice("--start-date=".length);
      continue;
    }
    if (arg.startsWith("--end-date=")) {
      endDate = arg.slice("--end-date=".length);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  assertDate(startDate, "start date");
  assertDate(endDate, "end date");
  if (startDate > endDate)
    throw new Error("start date must be on or before end date");

  return { startDate, endDate, dryRun };
}

function assertDate(value: string, label: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${label} is not a valid date`);
  }
}

function requiredString(
  row: Record<string, string | null>,
  key: string,
): string {
  const value = row[key]?.trim();
  if (!value) throw new Error(`Athena row is missing ${key}`);
  return value;
}

function integerValue(row: Record<string, string | null>, key: string): number {
  const value = Number(row[key] ?? "0");
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `Athena returned an invalid integer for ${key}: ${row[key]}`,
    );
  }
  return value;
}

function classificationSql(): string {
  return `
CASE
  WHEN lower(trim(order_channel)) = 'doordash' THEN '7777833'
  WHEN lower(trim(order_channel)) = 'ubereats' THEN '7777832'
  WHEN lower(trim(order_channel)) = 'grubhub' THEN '7777834'
  WHEN lower(trim(order_channel)) = 'ezcater' THEN '6'
  WHEN lower(trim(order_channel)) = 'in store'
    AND lower(trim(order_type)) IN ('dine in', 'dine-in') THEN '1'
  WHEN lower(trim(order_channel)) = 'in store'
    AND lower(trim(order_type)) IN ('drive thru', 'drive through') THEN '3'
  WHEN lower(trim(order_channel)) = 'in store'
    AND lower(trim(order_type)) IN ('take out', 'takeout') THEN '5'
  ELSE NULL
END`;
}

function sourceSummarySql(startDate: string, endDate: string): string {
  return `
SELECT
  count(*) AS total_source_rows,
  count_if(report_transaction_eligible OR report_sales_eligible) AS eligible_source_rows,
  count(DISTINCT CASE
    WHEN report_transaction_eligible OR report_sales_eligible THEN source_record_key
  END) AS unique_eligible_keys,
  count_if(report_transaction_eligible) AS check_count,
  COALESCE(sum(CASE WHEN report_transaction_eligible THEN guest_count ELSE 0 END), 0)
    AS guest_count,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END), 0)
    AS net_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN gross_sales_cents ELSE 0 END), 0)
    AS gross_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN taxes_cents ELSE 0 END), 0)
    AS taxes_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN discounts_cents ELSE 0 END), 0)
    AS discounts_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN tips_cents ELSE 0 END), 0)
    AS tips_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN total_cents ELSE 0 END), 0)
    AS total_cents,
  count_if(
    (report_transaction_eligible OR report_sales_eligible) AND check_ts IS NULL
  ) AS missing_check_timestamps
FROM gcp_silver.dunn_checks_canonical_v1
WHERE restaurant = '${BRAND_KEY}'
  AND source_dataset = '${SOURCE_DATASET}'
  AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
`.trim();
}

function aggregateSql(startDate: string, endDate: string): string {
  const revCenterCase = classificationSql();
  return `
WITH classified AS (
  SELECT
    TRY_CAST(store_id AS bigint) AS source_store_id,
    COALESCE(NULLIF(trim(store_name), ''), concat('Store ', store_id)) AS store_name,
    busi_date AS business_date,
    COALESCE(CAST(EXTRACT(HOUR FROM check_ts) AS integer), -1) AS hour_of_day,
    COALESCE(NULLIF(trim(order_channel), ''), 'Unknown') AS source_order_channel,
    COALESCE(NULLIF(trim(order_type), ''), 'Unknown') AS source_order_type,
    ${revCenterCase} AS rev_center_id,
    report_transaction_eligible,
    report_sales_eligible,
    guest_count,
    report_net_sales_cents,
    gross_sales_cents,
    taxes_cents,
    discounts_cents,
    tips_cents,
    total_cents
  FROM gcp_silver.dunn_checks_canonical_v1
  WHERE restaurant = '${BRAND_KEY}'
    AND source_dataset = '${SOURCE_DATASET}'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND (report_transaction_eligible OR report_sales_eligible)
),
labeled AS (
  SELECT
    *,
    CASE rev_center_id
      WHEN '1' THEN 'Dine In'
      WHEN '3' THEN 'Drive Through'
      WHEN '5' THEN 'Take Out'
      WHEN '6' THEN 'EZCater'
      WHEN '7777832' THEN 'UberEats'
      WHEN '7777833' THEN 'DoorDash'
      WHEN '7777834' THEN 'Grubhub'
      ELSE concat('Legacy: ', source_order_channel, ' / ', source_order_type)
    END AS rev_center_name,
    COALESCE(
      rev_center_id,
      concat(
        'legacy:',
        lower(regexp_replace(source_order_channel, '[^a-zA-Z0-9]+', '_')),
        ':',
        lower(regexp_replace(source_order_type, '[^a-zA-Z0-9]+', '_'))
      )
    ) AS revenue_center_key,
    CASE
      WHEN lower(source_order_channel) IN ('doordash', 'ubereats', 'grubhub', 'ezcater')
        THEN 'direct_channel'
      WHEN lower(source_order_channel) = 'in store'
        AND lower(source_order_type) IN (
          'dine in', 'dine-in', 'drive thru', 'drive through', 'take out', 'takeout'
        ) THEN 'qu_order_type'
      ELSE 'unresolved'
    END AS mapping_method
  FROM classified
)
SELECT
  source_store_id,
  store_name,
  business_date,
  hour_of_day,
  revenue_center_key,
  rev_center_id,
  rev_center_name,
  source_order_channel,
  source_order_type,
  mapping_method,
  count(*) AS source_check_rows,
  count_if(report_transaction_eligible) AS check_count,
  COALESCE(sum(CASE WHEN report_transaction_eligible THEN guest_count ELSE 0 END), 0)
    AS guest_count,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END), 0)
    AS net_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN gross_sales_cents ELSE 0 END), 0)
    AS gross_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN taxes_cents ELSE 0 END), 0)
    AS taxes_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN discounts_cents ELSE 0 END), 0)
    AS discounts_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN tips_cents ELSE 0 END), 0)
    AS tips_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN total_cents ELSE 0 END), 0)
    AS total_cents
FROM labeled
GROUP BY
  source_store_id,
  store_name,
  business_date,
  hour_of_day,
  revenue_center_key,
  rev_center_id,
  rev_center_name,
  source_order_channel,
  source_order_type,
  mapping_method
ORDER BY business_date, source_store_id, hour_of_day, revenue_center_key
`.trim();
}

function sourceDailySql(startDate: string, endDate: string): string {
  return `
SELECT
  TRY_CAST(store_id AS bigint) AS source_store_id,
  busi_date AS business_date,
  count_if(report_transaction_eligible OR report_sales_eligible) AS source_check_rows,
  count_if(report_transaction_eligible) AS check_count,
  COALESCE(sum(CASE WHEN report_transaction_eligible THEN guest_count ELSE 0 END), 0)
    AS guest_count,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END), 0)
    AS net_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN gross_sales_cents ELSE 0 END), 0)
    AS gross_sales_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN taxes_cents ELSE 0 END), 0)
    AS taxes_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN discounts_cents ELSE 0 END), 0)
    AS discounts_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN tips_cents ELSE 0 END), 0)
    AS tips_cents,
  COALESCE(sum(CASE WHEN report_sales_eligible THEN total_cents ELSE 0 END), 0)
    AS total_cents
FROM gcp_silver.dunn_checks_canonical_v1
WHERE restaurant = '${BRAND_KEY}'
  AND source_dataset = '${SOURCE_DATASET}'
  AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
GROUP BY TRY_CAST(store_id AS bigint), busi_date
ORDER BY business_date, source_store_id
`.trim();
}

function parseSummary(rows: Record<string, string | null>[]): SourceSummary {
  if (rows.length !== 1)
    throw new Error("Athena source summary returned no row");
  const row = rows[0];
  return {
    totalSourceRows: integerValue(row, "total_source_rows"),
    eligibleSourceRows: integerValue(row, "eligible_source_rows"),
    uniqueEligibleKeys: integerValue(row, "unique_eligible_keys"),
    checkCount: integerValue(row, "check_count"),
    guestCount: integerValue(row, "guest_count"),
    netSalesCents: integerValue(row, "net_sales_cents"),
    grossSalesCents: integerValue(row, "gross_sales_cents"),
    taxesCents: integerValue(row, "taxes_cents"),
    discountsCents: integerValue(row, "discounts_cents"),
    tipsCents: integerValue(row, "tips_cents"),
    totalCents: integerValue(row, "total_cents"),
    missingCheckTimestamps: integerValue(row, "missing_check_timestamps"),
  };
}

function parseAggregateRows(
  rows: Record<string, string | null>[],
): AggregateRow[] {
  return rows.map((row) => {
    const revCenterId = row.rev_center_id?.trim() || null;
    const mappingMethod = requiredString(row, "mapping_method");
    if (
      !["direct_channel", "qu_order_type", "unresolved"].includes(mappingMethod)
    ) {
      throw new Error(`Unexpected mapping method: ${mappingMethod}`);
    }
    return {
      sourceStoreId: integerValue(row, "source_store_id"),
      storeName: requiredString(row, "store_name"),
      businessDate: requiredString(row, "business_date"),
      hourOfDay: integerValue(row, "hour_of_day"),
      revenueCenterKey: requiredString(row, "revenue_center_key"),
      revCenterId,
      revCenterName: requiredString(row, "rev_center_name"),
      sourceOrderChannel: requiredString(row, "source_order_channel"),
      sourceOrderType: requiredString(row, "source_order_type"),
      mappingMethod: mappingMethod as AggregateRow["mappingMethod"],
      sourceCheckRows: integerValue(row, "source_check_rows"),
      checkCount: integerValue(row, "check_count"),
      guestCount: integerValue(row, "guest_count"),
      netSalesCents: integerValue(row, "net_sales_cents"),
      grossSalesCents: integerValue(row, "gross_sales_cents"),
      taxesCents: integerValue(row, "taxes_cents"),
      discountsCents: integerValue(row, "discounts_cents"),
      tipsCents: integerValue(row, "tips_cents"),
      totalCents: integerValue(row, "total_cents"),
    };
  });
}

function parseSourceDailyRows(
  rows: Record<string, string | null>[],
): SourceDailyRow[] {
  return rows.map((row) => ({
    sourceStoreId: integerValue(row, "source_store_id"),
    businessDate: requiredString(row, "business_date"),
    sourceCheckRows: integerValue(row, "source_check_rows"),
    checkCount: integerValue(row, "check_count"),
    guestCount: integerValue(row, "guest_count"),
    netSalesCents: integerValue(row, "net_sales_cents"),
    grossSalesCents: integerValue(row, "gross_sales_cents"),
    taxesCents: integerValue(row, "taxes_cents"),
    discountsCents: integerValue(row, "discounts_cents"),
    tipsCents: integerValue(row, "tips_cents"),
    totalCents: integerValue(row, "total_cents"),
  }));
}

function sumRows(rows: AggregateRow[]): MetricTotals {
  return rows.reduce<MetricTotals>(
    (totals, row) => ({
      sourceCheckRows: totals.sourceCheckRows + row.sourceCheckRows,
      checkCount: totals.checkCount + row.checkCount,
      guestCount: totals.guestCount + row.guestCount,
      netSalesCents: totals.netSalesCents + row.netSalesCents,
      grossSalesCents: totals.grossSalesCents + row.grossSalesCents,
      taxesCents: totals.taxesCents + row.taxesCents,
      discountsCents: totals.discountsCents + row.discountsCents,
      tipsCents: totals.tipsCents + row.tipsCents,
      totalCents: totals.totalCents + row.totalCents,
    }),
    {
      sourceCheckRows: 0,
      checkCount: 0,
      guestCount: 0,
      netSalesCents: 0,
      grossSalesCents: 0,
      taxesCents: 0,
      discountsCents: 0,
      tipsCents: 0,
      totalCents: 0,
    },
  );
}

function assertConservation(
  summary: SourceSummary,
  totals: MetricTotals,
): void {
  const expected: MetricTotals = {
    sourceCheckRows: summary.eligibleSourceRows,
    checkCount: summary.checkCount,
    guestCount: summary.guestCount,
    netSalesCents: summary.netSalesCents,
    grossSalesCents: summary.grossSalesCents,
    taxesCents: summary.taxesCents,
    discountsCents: summary.discountsCents,
    tipsCents: summary.tipsCents,
    totalCents: summary.totalCents,
  };
  for (const key of Object.keys(expected) as (keyof MetricTotals)[]) {
    if (totals[key] !== expected[key]) {
      throw new Error(
        `QA failed for ${key}: aggregate=${totals[key]} source=${expected[key]}`,
      );
    }
  }
  if (summary.eligibleSourceRows !== summary.uniqueEligibleKeys) {
    throw new Error(
      `QA failed: ${summary.eligibleSourceRows} eligible rows but ${summary.uniqueEligibleKeys} unique source keys`,
    );
  }
}

function dailyKey(sourceStoreId: number, businessDate: string): string {
  return `${sourceStoreId}|${businessDate}`;
}

function emptyTotals(): MetricTotals {
  return {
    sourceCheckRows: 0,
    checkCount: 0,
    guestCount: 0,
    netSalesCents: 0,
    grossSalesCents: 0,
    taxesCents: 0,
    discountsCents: 0,
    tipsCents: 0,
    totalCents: 0,
  };
}

function assertStoreDayConservation(
  sourceRows: SourceDailyRow[],
  aggregateRows: AggregateRow[],
): void {
  const aggregateByDay = new Map<string, MetricTotals>();
  for (const row of aggregateRows) {
    const key = dailyKey(row.sourceStoreId, row.businessDate);
    const totals = aggregateByDay.get(key) ?? emptyTotals();
    for (const metric of Object.keys(totals) as (keyof MetricTotals)[]) {
      totals[metric] += row[metric];
    }
    aggregateByDay.set(key, totals);
  }

  assertDailyRowsEqual(
    sourceRows,
    [...aggregateByDay.entries()].map(([key, totals]) => {
      const [sourceStoreId, businessDate] = key.split("|");
      return {
        ...totals,
        sourceStoreId: Number(sourceStoreId),
        businessDate,
      };
    }),
    "Athena aggregate",
  );
}

function assertDailyRowsEqual(
  expectedRows: SourceDailyRow[],
  actualRows: SourceDailyRow[],
  label: string,
): void {
  const actualByDay = new Map(
    actualRows.map((row) => [
      dailyKey(row.sourceStoreId, row.businessDate),
      row,
    ]),
  );
  if (actualByDay.size !== expectedRows.length) {
    throw new Error(
      `${label} store-day QA failed: actual=${actualByDay.size} source=${expectedRows.length}`,
    );
  }
  for (const source of expectedRows) {
    const key = dailyKey(source.sourceStoreId, source.businessDate);
    const actual = actualByDay.get(key);
    if (!actual) throw new Error(`${label} store-day QA is missing ${key}`);
    const metrics = Object.keys(emptyTotals()) as (keyof MetricTotals)[];
    for (const metric of metrics) {
      if (actual[metric] !== source[metric]) {
        throw new Error(
          `${label} store-day QA failed for ${key} ${metric}: actual=${actual[metric]} source=${source[metric]}`,
        );
      }
    }
  }
}

async function loadTargetDailyRows(
  startDate: string,
  endDate: string,
): Promise<SourceDailyRow[]> {
  const result = await pool.query<Record<string, string | null>>(
    `SELECT
       source_store_id::text AS source_store_id,
       business_date::text AS business_date,
       sum(source_check_rows)::text AS source_check_rows,
       sum(check_count)::text AS check_count,
       sum(guest_count)::text AS guest_count,
       sum(net_sales_cents)::text AS net_sales_cents,
       sum(gross_sales_cents)::text AS gross_sales_cents,
       sum(taxes_cents)::text AS taxes_cents,
       sum(discounts_cents)::text AS discounts_cents,
       sum(tips_cents)::text AS tips_cents,
       sum(total_cents)::text AS total_cents
     FROM ${TARGET_TABLE}
     WHERE brand_key = $1
       AND source_dataset = $2
       AND business_date BETWEEN $3::date AND $4::date
     GROUP BY source_store_id, business_date
     ORDER BY business_date, source_store_id`,
    [BRAND_KEY, SOURCE_DATASET, startDate, endDate],
  );
  return parseSourceDailyRows(result.rows);
}

async function resolveStores(rows: AggregateRow[]): Promise<LoadRow[]> {
  const result = await pool.query<{
    id: string;
    source_store_id: string;
  }>(`
    SELECT
      id::text,
      COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0') AS source_store_id
    FROM public.stores
    WHERE brand_key = '${BRAND_KEY}'
      AND store_key ~ '^[0-9]+$'
  `);
  const storeIds = new Map(
    result.rows.map((row) => [Number(row.source_store_id), Number(row.id)]),
  );
  const missing = [...new Set(rows.map((row) => row.sourceStoreId))]
    .filter((sourceStoreId) => !storeIds.has(sourceStoreId))
    .sort((left, right) => left - right);
  if (missing.length > 0) {
    throw new Error(`QU stores are missing from Neon: ${missing.join(", ")}`);
  }
  return rows.map((row) => ({
    ...row,
    storeId: storeIds.get(row.sourceStoreId) as number,
  }));
}

function rowKey(row: LoadRow): string {
  return [
    BRAND_KEY,
    row.businessDate,
    row.storeId,
    row.hourOfDay,
    SOURCE_DATASET,
    row.sourceOrderChannel,
    row.sourceOrderType,
  ].join("|");
}

function assertUniqueRows(rows: LoadRow[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = rowKey(row);
    if (seen.has(key)) throw new Error(`Duplicate aggregate key: ${key}`);
    seen.add(key);
  }
}

function chunks<T>(rows: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += size) {
    result.push(rows.slice(index, index + size));
  }
  return result;
}

async function insertStageRows(
  client: PoolClient,
  rows: LoadRow[],
): Promise<void> {
  const sql = `
WITH source AS (
  SELECT *
  FROM jsonb_to_recordset($1::jsonb) AS row(
    store_id bigint,
    source_store_id bigint,
    store_name text,
    business_date date,
    hour_of_day smallint,
    revenue_center_key text,
    rev_center_id text,
    rev_center_name text,
    source_order_channel text,
    source_order_type text,
    mapping_method text,
    source_check_rows integer,
    check_count integer,
    guest_count integer,
    net_sales_cents bigint,
    gross_sales_cents bigint,
    taxes_cents bigint,
    discounts_cents bigint,
    tips_cents bigint,
    total_cents bigint
  )
)
INSERT INTO dunn_qu_rev_center_stage (
  brand_key,
  business_date,
  store_id,
  source_store_id,
  store_name,
  hour_of_day,
  revenue_center_key,
  rev_center_id,
  rev_center_name,
  source_order_channel,
  source_order_type,
  mapping_method,
  source_dataset,
  source_check_rows,
  check_count,
  guest_count,
  net_sales_cents,
  gross_sales_cents,
  taxes_cents,
  discounts_cents,
  tips_cents,
  total_cents,
  extraction_version,
  loaded_at
)
SELECT
  $2,
  source.business_date,
  source.store_id,
  source.source_store_id,
  source.store_name,
  source.hour_of_day,
  source.revenue_center_key,
  source.rev_center_id,
  source.rev_center_name,
  source.source_order_channel,
  source.source_order_type,
  source.mapping_method,
  $3,
  source.source_check_rows,
  source.check_count,
  source.guest_count,
  source.net_sales_cents,
  source.gross_sales_cents,
  source.taxes_cents,
  source.discounts_cents,
  source.tips_cents,
  source.total_cents,
  $4,
  now()
FROM source
`;
  const batches = chunks(rows, BATCH_SIZE);
  for (let index = 0; index < batches.length; index += 1) {
    const payload = batches[index].map((row) => ({
      store_id: row.storeId,
      source_store_id: row.sourceStoreId,
      store_name: row.storeName,
      business_date: row.businessDate,
      hour_of_day: row.hourOfDay,
      revenue_center_key: row.revenueCenterKey,
      rev_center_id: row.revCenterId,
      rev_center_name: row.revCenterName,
      source_order_channel: row.sourceOrderChannel,
      source_order_type: row.sourceOrderType,
      mapping_method: row.mappingMethod,
      source_check_rows: row.sourceCheckRows,
      check_count: row.checkCount,
      guest_count: row.guestCount,
      net_sales_cents: row.netSalesCents,
      gross_sales_cents: row.grossSalesCents,
      taxes_cents: row.taxesCents,
      discounts_cents: row.discountsCents,
      tips_cents: row.tipsCents,
      total_cents: row.totalCents,
    }));
    await client.query(sql, [
      JSON.stringify(payload),
      BRAND_KEY,
      SOURCE_DATASET,
      EXTRACTION_VERSION,
    ]);
    if ((index + 1) % 20 === 0 || index === batches.length - 1) {
      console.log(`Staged batch ${index + 1}/${batches.length}`);
    }
  }
}

async function publishRows(
  rows: LoadRow[],
  startDate: string,
  endDate: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('dunn_qu_rev_center_v1_backfill'))",
    );
    await client.query(`
      CREATE TEMP TABLE dunn_qu_rev_center_stage
      (LIKE ${TARGET_TABLE} INCLUDING DEFAULTS)
      ON COMMIT DROP
    `);
    await insertStageRows(client, rows);

    const duplicateResult = await client.query<{ duplicates: string }>(`
      SELECT count(*)::text AS duplicates
      FROM (
        SELECT
          brand_key,
          business_date,
          store_id,
          hour_of_day,
          source_dataset,
          source_order_channel,
          source_order_type
        FROM dunn_qu_rev_center_stage
        GROUP BY 1,2,3,4,5,6,7
        HAVING count(*) > 1
      ) duplicate_keys
    `);
    if (Number(duplicateResult.rows[0]?.duplicates ?? "0") !== 0) {
      throw new Error("Staging table contains duplicate aggregate keys");
    }

    await client.query(
      `DELETE FROM ${TARGET_TABLE}
       WHERE brand_key = $1
         AND source_dataset = $2
         AND business_date BETWEEN $3::date AND $4::date`,
      [BRAND_KEY, SOURCE_DATASET, startDate, endDate],
    );
    await client.query(
      `INSERT INTO ${TARGET_TABLE} SELECT * FROM dunn_qu_rev_center_stage`,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function qaReport(
  summary: SourceSummary,
  rows: AggregateRow[],
  storeDays: number,
  startDate: string,
  endDate: string,
): Record<string, unknown> {
  const mappedRows = rows
    .filter((row) => row.mappingMethod !== "unresolved")
    .reduce((sum, row) => sum + row.sourceCheckRows, 0);
  const unresolvedRows = rows
    .filter((row) => row.mappingMethod === "unresolved")
    .reduce((sum, row) => sum + row.sourceCheckRows, 0);
  const centers = new Map<string, number>();
  const unresolved = new Map<string, number>();
  for (const row of rows) {
    const target = row.mappingMethod === "unresolved" ? unresolved : centers;
    const label =
      row.mappingMethod === "unresolved"
        ? `${row.sourceOrderChannel} / ${row.sourceOrderType}`
        : `${row.revCenterId} ${row.revCenterName}`;
    target.set(label, (target.get(label) ?? 0) + row.sourceCheckRows);
  }
  return {
    dateRange: { startDate, endDate },
    source: {
      dataset: SOURCE_DATASET,
      totalRows: summary.totalSourceRows,
      eligibleRows: summary.eligibleSourceRows,
      uniqueEligibleKeys: summary.uniqueEligibleKeys,
      missingCheckTimestamps: summary.missingCheckTimestamps,
    },
    extraction: {
      version: EXTRACTION_VERSION,
      aggregateRows: rows.length,
      mappedChecks: mappedRows,
      unresolvedChecks: unresolvedRows,
      mappedPercent:
        summary.eligibleSourceRows === 0
          ? 0
          : Number(
              ((mappedRows / summary.eligibleSourceRows) * 100).toFixed(3),
            ),
      centers: Object.fromEntries([...centers.entries()].sort()),
      unresolved: Object.fromEntries([...unresolved.entries()].sort()),
    },
    conservation: {
      checks: summary.checkCount,
      netSalesCents: summary.netSalesCents,
      storeDays,
      storeDayStatus: "passed",
      status: "passed",
    },
  };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  console.log(
    `Loading Dunn QU revenue centers ${options.startDate}..${options.endDate}`,
  );

  const [summaryRows, rawAggregateRows, rawSourceDailyRows] = await Promise.all(
    [
      runAthenaQuery(sourceSummarySql(options.startDate, options.endDate), {
        cacheTtlSeconds: 0,
        timeoutMs: 600_000,
      }),
      runAthenaQuery(aggregateSql(options.startDate, options.endDate), {
        cacheTtlSeconds: 0,
        timeoutMs: 600_000,
      }),
      runAthenaQuery(sourceDailySql(options.startDate, options.endDate), {
        cacheTtlSeconds: 0,
        timeoutMs: 600_000,
      }),
    ],
  );
  const summary = parseSummary(summaryRows);
  const aggregateRows = parseAggregateRows(rawAggregateRows);
  const sourceDailyRows = parseSourceDailyRows(rawSourceDailyRows);
  if (aggregateRows.length === 0)
    throw new Error("Athena returned no QU aggregates");

  assertConservation(summary, sumRows(aggregateRows));
  assertStoreDayConservation(sourceDailyRows, aggregateRows);
  const loadRows = await resolveStores(aggregateRows);
  assertUniqueRows(loadRows);
  const report = qaReport(
    summary,
    aggregateRows,
    sourceDailyRows.length,
    options.startDate,
    options.endDate,
  );
  console.log(JSON.stringify(report, null, 2));

  if (options.dryRun) {
    console.log("Dry run complete; Neon was not modified.");
    return;
  }

  await publishRows(loadRows, options.startDate, options.endDate);
  const targetDailyRows = await loadTargetDailyRows(
    options.startDate,
    options.endDate,
  );
  assertDailyRowsEqual(sourceDailyRows, targetDailyRows, "Neon target");
  const target = await pool.query<{
    aggregate_rows: string;
    source_check_rows: string;
    check_count: string;
    net_sales_cents: string;
  }>(
    `SELECT
       count(*)::text AS aggregate_rows,
       COALESCE(sum(source_check_rows), 0)::text AS source_check_rows,
       COALESCE(sum(check_count), 0)::text AS check_count,
       COALESCE(sum(net_sales_cents), 0)::text AS net_sales_cents
     FROM ${TARGET_TABLE}
     WHERE brand_key = $1
       AND source_dataset = $2
       AND business_date BETWEEN $3::date AND $4::date`,
    [BRAND_KEY, SOURCE_DATASET, options.startDate, options.endDate],
  );
  const targetRow = target.rows[0];
  if (
    Number(targetRow.source_check_rows) !== summary.eligibleSourceRows ||
    Number(targetRow.check_count) !== summary.checkCount ||
    Number(targetRow.net_sales_cents) !== summary.netSalesCents
  ) {
    throw new Error(`Post-load Neon QA failed: ${JSON.stringify(targetRow)}`);
  }
  console.log(
    `Neon load complete: ${JSON.stringify({ ...targetRow, store_day_qa: "passed" })}`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
