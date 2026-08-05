import { runAthenaQuery } from "../athena/athena.service";

const TIME_ZONE = "America/Los_Angeles";
const LOOKBACK_DAYS = 90;
const BASELINE_DAYS = 56;
const BASELINE_SAMPLES = 8;
const MIN_BASELINE_SAMPLES = 4;
const STORE_COVERAGE_RATIO = 0.75;
const VOLUME_RATIO = 0.5;
const READINESS_CACHE_TTL_SECONDS = 60;

export type DunnLtoDailyMetric = {
  businessDate: string;
  checks: number;
  items: number;
  checkSites: number;
  itemSites: number;
};

export type DunnLtoReadiness = {
  evaluatedDate: string;
  isComplete: boolean;
  latestCompleteDate: string | null;
  evaluatedAt: string;
};

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toUtcDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function shiftYmd(ymd: string, days: number): string {
  const date = toUtcDate(ymd);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dayDistance(earlier: string, later: string): number {
  return Math.round(
    (toUtcDate(later).getTime() - toUtcDate(earlier).getTime()) / 86_400_000,
  );
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function metricIsComplete(
  candidate: DunnLtoDailyMetric,
  priorMetrics: DunnLtoDailyMetric[],
): boolean {
  const candidateWeekday = toUtcDate(candidate.businessDate).getUTCDay();
  const baseline = priorMetrics
    .filter((metric) => {
      const distance = dayDistance(metric.businessDate, candidate.businessDate);
      return (
        distance > 0 &&
        distance <= BASELINE_DAYS &&
        toUtcDate(metric.businessDate).getUTCDay() === candidateWeekday
      );
    })
    .slice(-BASELINE_SAMPLES);

  if (baseline.length < MIN_BASELINE_SAMPLES) return false;

  const requiredCheckSites = Math.ceil(
    median(baseline.map((metric) => metric.checkSites)) * STORE_COVERAGE_RATIO,
  );
  const requiredItemSites = Math.ceil(
    median(baseline.map((metric) => metric.itemSites)) * STORE_COVERAGE_RATIO,
  );
  const requiredChecks =
    median(baseline.map((metric) => metric.checks)) * VOLUME_RATIO;
  const requiredItems =
    median(baseline.map((metric) => metric.items)) * VOLUME_RATIO;

  return (
    candidate.checkSites >= requiredCheckSites &&
    candidate.itemSites >= requiredItemSites &&
    candidate.checks >= requiredChecks &&
    candidate.items >= requiredItems
  );
}

export function evaluateDunnLtoReadiness(
  metrics: DunnLtoDailyMetric[],
  evaluatedDate: string,
): Omit<DunnLtoReadiness, "evaluatedAt"> {
  if (!isYmd(evaluatedDate)) {
    throw new Error("evaluatedDate must use YYYY-MM-DD");
  }

  const sorted = [...metrics]
    .filter(
      (metric) =>
        isYmd(metric.businessDate) && metric.businessDate <= evaluatedDate,
    )
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate));

  let latestCompleteDate: string | null = null;
  let isComplete = false;

  sorted.forEach((metric, index) => {
    const complete = metricIsComplete(metric, sorted.slice(0, index));
    if (complete) latestCompleteDate = metric.businessDate;
    if (metric.businessDate === evaluatedDate) isComplete = complete;
  });

  return { evaluatedDate, isComplete, latestCompleteDate };
}

export function yesterdayInLosAngeles(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)?.value ?? "";
  const localDate = `${part("year")}-${part("month")}-${part("day")}`;
  return shiftYmd(localDate, -1);
}

function buildReadinessSql(startDate: string, endDate: string): string {
  return `
WITH checks AS (
  SELECT
    busi_date AS business_date,
    COUNT(*) AS checks,
    COUNT(DISTINCT site_id) AS check_sites
  FROM gcp_bronze.plum_checks_latest
  WHERE restaurant = 'dunn_brothers'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  GROUP BY busi_date
),
items AS (
  SELECT
    busi_date AS business_date,
    COUNT(*) AS items,
    COUNT(DISTINCT site_id) AS item_sites
  FROM gcp_bronze.plum_items_latest
  WHERE restaurant = 'dunn_brothers'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  GROUP BY busi_date
)
SELECT
  CAST(COALESCE(c.business_date, i.business_date) AS varchar) AS business_date,
  CAST(COALESCE(c.checks, 0) AS varchar) AS checks,
  CAST(COALESCE(i.items, 0) AS varchar) AS items,
  CAST(COALESCE(c.check_sites, 0) AS varchar) AS check_sites,
  CAST(COALESCE(i.item_sites, 0) AS varchar) AS item_sites
FROM checks c
FULL OUTER JOIN items i ON i.business_date = c.business_date
ORDER BY business_date
  `.trim();
}

function parseCount(value: string | null, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid Dunn readiness ${field}: ${String(value)}`);
  }
  return parsed;
}

export async function getDunnLtoReadiness(
  now = new Date(),
): Promise<DunnLtoReadiness> {
  const evaluatedDate = yesterdayInLosAngeles(now);
  const startDate = shiftYmd(evaluatedDate, -LOOKBACK_DAYS);
  const rows = await runAthenaQuery(
    buildReadinessSql(startDate, evaluatedDate),
    {
      cacheTtlSeconds: READINESS_CACHE_TTL_SECONDS,
    },
  );
  const metrics = rows.map((row) => {
    const businessDate = row.business_date ?? "";
    if (!isYmd(businessDate)) {
      throw new Error(`Invalid Dunn readiness business_date: ${businessDate}`);
    }
    return {
      businessDate,
      checks: parseCount(row.checks, "checks"),
      items: parseCount(row.items, "items"),
      checkSites: parseCount(row.check_sites, "check_sites"),
      itemSites: parseCount(row.item_sites, "item_sites"),
    };
  });

  return {
    ...evaluateDunnLtoReadiness(metrics, evaluatedDate),
    evaluatedAt: now.toISOString(),
  };
}
