import { pool } from "../config/db";
import type { Pool } from "pg";
import { getAccessExecution } from "../services/accessV2/runtime";
import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../services/accessV2/sqlScope";

export type MooyahSalesView = "daily" | "weekly" | "hourly";
type Store = { id: number; storeKey: string; name: string };
type StoreDay = { storeId: number; date: string };
type SalesDay = StoreDay & {
  netCents: number;
  grossCents: number;
  taxCents: number;
  checks: number;
};
type SalesHour = StoreDay & { hour: number; netCents: number; checks: number };
export type MooyahHourlyPeriod = "DAY" | "WTD" | "4W";
type SalesReport = {
  history: {
    start: string;
    end: string;
    expected: number;
    reported: number;
    netCents: number | null;
    checks: number | null;
    priorNetCents: number | null;
  }[];
  date: string;
  start: string;
  end: string;
  stores: Store[];
  expected: StoreDay[];
  days: SalesDay[];
  hourly: SalesHour[];
  comparison: {
    start: string;
    end: string;
    expected: StoreDay[];
    days: SalesDay[];
  } | null;
};

export class SalesScopeError extends Error {}

export async function readMooyahSales(
  view: MooyahSalesView,
  date: string | null,
  storeId: number | null,
  db: Pick<Pool, "query"> = pool,
  hourlyPeriod: MooyahHourlyPeriod = "DAY",
  weekday: number | null = null,
): Promise<SalesReport> {
  const execution = getAccessExecution();
  const operation = execution?.operation;
  const scope = execution?.scopes.mooyah;
  const moduleId = `${view}-sales`;
  // The generic SQL helpers allow legacy callers; this module has no legacy grant.
  if (
    !execution ||
    !scope ||
    operation?.kind !== "module" ||
    operation.moduleId !== moduleId ||
    operation.brandKey !== "mooyah" ||
    operation.action !== "read" ||
    scope.moduleId !== moduleId ||
    scope.action !== "read" ||
    scope.brandKey !== "mooyah"
  )
    throw new SalesScopeError();

  const storeScope = postgresAccessPredicate({ store: "s.id" });
  const factScope = postgresAccessPredicate({
    store: "f.store_id",
    date: "f.business_date",
  });
  const expectedScope = postgresAccessPredicate({
    store: "s.id",
    date: "d.day",
  });
  const periodScope = postgresAccessPredicate({ store: "d.id", date: "d.day" });
  // This scraper persists verified four-zero cash reports with no_data=true.
  // A missing cash report produces no fact row at all.
  const dailySource = `f.brand_key = 'mooyah' AND f.source = 'plum_pos'
    AND (NOT f.no_data OR (f.net_sales = 0 AND f.gross_sales = 0 AND f.tax = 0 AND f.trans_count = 0))`;
  const latestDaily = `SELECT max(f.business_date) FROM public.plum_daily_store_sales f
    JOIN selected s ON s.id = f.store_id WHERE ${dailySource} AND ${factScope}`;
  const latestHourly = `SELECT max(f.business_date) FROM public.mooyah_plum_hourly_sales f
    JOIN selected s ON s.id = f.store_id WHERE ${factScope}`;
  const weekStart = "date_trunc('week', day::timestamp)::date";
  const reportStart =
    view === "weekly" || (view === "hourly" && hourlyPeriod === "WTD")
      ? weekStart
      : view === "hourly" && hourlyPeriod === "4W"
        ? "day - 27"
        : "day";
  const historyStart =
    view === "weekly"
      ? `(${weekStart} - 77)`
      : view === "daily"
        ? "day - 83"
        : reportStart;
  const historyBucket =
    view === "weekly" ? "date_trunc('week', c.day::timestamp)::date" : "c.day";

  // Both reports share their store and calendar scope, but read independent Plum sources.
  const calendar = `
    WITH roster AS MATERIALIZED (
      SELECT s.id, s.store_key, s.display_name
      FROM public.mooyah_sales_reporting_stores approved
      JOIN public.stores s ON s.id = approved.store_id
      WHERE s.brand_key = 'mooyah' AND ${storeScope}
    ), selected AS (
      SELECT id FROM roster WHERE $2::bigint IS NULL OR id = $2
    ), target AS (
      SELECT coalesce($1::date, (${view === "hourly" ? latestHourly : latestDaily}),
        (now() AT TIME ZONE 'UTC')::date - 1) AS day
    ), bounds AS (
      SELECT greatest(DATE '0001-01-01',${reportStart}) AS start, day AS finish,
        greatest(DATE '0001-01-01',${historyStart}) AS history_start FROM target
    ), dates AS (
      SELECT b.history_start + n AS day FROM bounds b
      CROSS JOIN LATERAL generate_series(0, b.finish - b.history_start) n
    ), authorized_days AS MATERIALIZED (
      SELECT s.id, d.day FROM selected s CROSS JOIN dates d
      WHERE ${expectedScope} AND ($3::int IS NULL OR extract(dow FROM d.day) = $3)
    )`;
  const stores = `coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'storeKey',store_key,'name',display_name)
    ORDER BY display_name,id) FROM roster), '[]'::jsonb)`;
  const allowedSelection = `$2::bigint IS NULL OR EXISTS (SELECT 1 FROM selected)`;
  const hourlyReport = `
    SELECT b.finish::text AS date, b.start::text AS start, b.finish::text AS end, ${stores} AS stores,
      coalesce((SELECT jsonb_agg(jsonb_build_object('storeId',id,'date',day) ORDER BY day,id)
        FROM authorized_days), '[]'::jsonb) AS expected,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'storeId',h.store_id,'date',h.business_date,'hour',h.hour,'netCents',(h.net_sales*100)::bigint,
        'checks',h.trans_count) ORDER BY h.business_date,h.store_id,h.hour)
        FROM public.mooyah_plum_hourly_sales h
        JOIN authorized_days d ON d.id=h.store_id AND d.day=h.business_date), '[]'::jsonb) AS hourly,
      '[]'::jsonb AS days, '[]'::jsonb AS history, NULL::jsonb AS comparison
    FROM bounds b WHERE ${allowedSelection}`;
  const dailyReport = `, candidates AS (
      SELECT false AS previous,id,day FROM authorized_days
      UNION ALL SELECT true,id,day - 364 FROM authorized_days WHERE day - 364 >= DATE '0001-01-01'
    ), facts AS MATERIALIZED (
      SELECT d.previous,d.id,d.day, f.net_sales,f.gross_sales,f.tax,f.trans_count
      FROM candidates d LEFT JOIN public.plum_daily_store_sales f
        ON f.store_id=d.id AND f.business_date=d.day AND ${dailySource}
      WHERE ${periodScope}
    ), totals AS (
      SELECT f.previous,
        jsonb_agg(jsonb_build_object('storeId',f.id,'date',f.day) ORDER BY f.day,f.id) AS expected,
        jsonb_agg(jsonb_build_object('storeId',f.id,'date',f.day,
          'netCents',(f.net_sales * 100)::bigint,'grossCents',(f.gross_sales * 100)::bigint,
          'taxCents',(f.tax * 100)::bigint,'checks',f.trans_count)
          ORDER BY f.day,f.id) FILTER (WHERE f.net_sales IS NOT NULL) AS days
      FROM facts f CROSS JOIN bounds b
      WHERE f.day >= CASE WHEN f.previous THEN b.start - 364 ELSE b.start END
      GROUP BY f.previous
    ), history AS (
      SELECT ${historyBucket} AS start, max(c.day) AS finish,
        count(*) AS expected, count(c.net_sales) AS reported,
        (sum(c.net_sales) * 100)::bigint AS net, sum(c.trans_count) AS checks,
        CASE WHEN count(c.net_sales)=count(*) AND count(p.net_sales)=count(*)
          THEN (sum(p.net_sales)*100)::bigint END AS prior_net
      FROM facts c LEFT JOIN facts p ON p.previous AND p.id=c.id AND p.day=c.day-364
      WHERE NOT c.previous GROUP BY ${historyBucket}
    )
    SELECT b.finish::text AS date, b.start::text AS start, b.finish::text AS end,
      ${stores} AS stores,
      coalesce(cur.expected, '[]'::jsonb) AS expected, coalesce(cur.days, '[]'::jsonb) AS days,
      '[]'::jsonb AS hourly,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'start',start,'end',finish,'expected',expected,'reported',reported,'netCents',net,'checks',checks,
        'priorNetCents',prior_net) ORDER BY start) FROM history), '[]'::jsonb) AS history,
      CASE WHEN b.start - 364 >= DATE '0001-01-01' THEN jsonb_build_object(
        'start', b.start - 364, 'end', b.finish - 364, 'expected', coalesce(prior.expected, '[]'::jsonb),
        'days', coalesce(prior.days, '[]'::jsonb)) END AS comparison
    FROM bounds b LEFT JOIN totals cur ON NOT cur.previous LEFT JOIN totals prior ON prior.previous
    WHERE ${allowedSelection}`;
  const result = await queryWithAccessScope<SalesReport>(
    db,
    "mooyah",
    calendar + (view === "hourly" ? hourlyReport : dailyReport),
    [date, storeId, view === "hourly" ? weekday : null],
  );
  if (!result.rows.length) throw new SalesScopeError();
  return result.rows[0];
}
