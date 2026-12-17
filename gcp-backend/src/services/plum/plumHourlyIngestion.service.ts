import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import {
  fetchRustyHourlyReports,
  fetchDunnHourlyReports,
  type PlumHourlyBatch,
} from "./rustyPlumProxy.service";
import type { PlumHourlyRequest } from "./nativePlumHours";

// Only register an adapter after its store mapping and tenant have been verified.
export const rustyHourly = {
  brand: "rusty_taco",
  fetch: fetchRustyHourlyReports,
};
export const dunnHourly = {
  brand: "dunn_brothers",
  fetch: fetchDunnHourlyReports,
};
type Adapter = {
  brand: string;
  fetch: (requests: PlumHourlyRequest[]) => Promise<PlumHourlyBatch>;
};
type Range = { from?: string; to?: string; store?: string; refresh?: boolean };
type Candidate = PlumHourlyRequest & {
  storeId: string;
  hasActivity: boolean;
  netCents: string | null;
  checks: number | null;
  recent: boolean;
  siteId: string | null;
  priorHours: number[] | null;
};
const batchSize = 30;

// Use the historical daily roster, including earlier fallback and no-data dates.
// A missing daily price/total isn't proof of closure. Never cross a POS cutover.
// Dunn's canonical table labels even pre-Plum history as plum_pos.
// Bound both candidate selection and writes by the verified store transition.
function routed(brand: string) {
  const eligible =
    brand === dunnHourly.brand
      ? `c.source_system='plum_pos' AND NOT c.no_data
   AND (c.net_sales<>0 OR c.trans_count>0)
   AND EXISTS (SELECT FROM public.dunn_store_source_transitions d
     WHERE d.brand_key=c.brand_key AND d.store_id=c.store_id AND c.business_date>=d.plum_start_date)`
      : "c.source_system IN ('plum_pos','altametrics')";
  return `${eligible}
 AND NOT EXISTS (SELECT 1 FROM public.pos_store_source_periods t
    WHERE t.brand_key=c.brand_key AND t.store_id=c.store_id AND t.enabled
    AND t.source_system<>'plum_pos' AND c.business_date>=t.effective_start_date
    AND (t.effective_end_date IS NULL OR c.business_date<=t.effective_end_date))`;
}

export async function hourlyCandidates(
  db: Pool,
  brand: string,
  range: Range,
  scheduled: boolean,
) {
  const { rows } = await db.query<Candidate>(
    `
  WITH settings AS (
    SELECT j.*, (now() AT TIME ZONE cfg.schedule_timezone)::date AS today,
      cfg.schedule_timezone AS tz
    FROM public.plum_hourly_jobs j JOIN public.plum_ingestion_configs cfg USING(brand_key)
    WHERE j.brand_key=$1
  )
  SELECT s.id::text AS "storeId", ltrim(s.store_key,'0') AS "storeKey",
    c.business_date::text AS "businessDate",
    (coalesce(c.net_sales,0)<>0 OR coalesce(c.trans_count,0)>0) AS "hasActivity",
    round(c.net_sales*100)::bigint::text AS "netCents", c.trans_count::integer AS checks,
    c.business_date>=j.today-3 AS recent, r.site_id::text AS "siteId",
    CASE WHEN r.hours IS NOT NULL THEN ARRAY(SELECT (b->>'hour')::int FROM jsonb_array_elements(r.hours) b) END AS "priorHours"
  FROM settings j
  JOIN public.pos_daily_store_sales_canonical c ON c.brand_key=j.brand_key
  JOIN public.stores s ON s.id=c.store_id AND s.brand_key=c.brand_key
  LEFT JOIN public.plum_hourly_reports r ON r.brand_key=c.brand_key AND r.store_id=c.store_id AND r.business_date=c.business_date
  WHERE (c.business_date>=j.start_date OR c.business_date=ANY(j.extra_dates))
    AND c.business_date<j.today AND ${routed(brand)}
    AND ($2::date IS NULL OR c.business_date>=$2)
    AND ($3::date IS NULL OR c.business_date<=$3)
    AND ($4::text IS NULL OR ltrim(s.store_key,'0')=$4)
    AND ltrim(s.store_key,'0') ~ '^[1-9][0-9]{0,8}$'
    AND NOT EXISTS (SELECT 1 FROM public.stores d WHERE d.brand_key=s.brand_key
         AND d.id<>s.id AND ltrim(d.store_key,'0')=ltrim(s.store_key,'0'))
    AND ($5 OR r.hours IS NULL OR r.last_error IS NOT NULL OR
         ($6 AND c.business_date>=j.today-3 AND (r.scraped_at AT TIME ZONE j.tz)::date<j.today))
    -- A historic day with neither daily nor hourly source data needs no
    -- repeated polling. A revised daily row makes it eligible again.
    AND ($5 OR (r.last_error='no_data' AND r.hours IS NULL AND c.no_data AND c.business_date<j.today-7) IS NOT TRUE)
    AND ($5 OR r.last_error IS NULL OR r.attempted_at<now()-CASE
         WHEN r.failure_count<3 THEN interval '1 hour'
         WHEN c.business_date>=j.today-3 THEN interval '6 hours'
         ELSE interval '7 days' END)
  ORDER BY recent DESC, c.no_data, r.failure_count NULLS FIRST, s.id, c.business_date DESC
  LIMIT CASE WHEN $6 THEN 30 END`,
    [
      brand,
      range.from ?? null,
      range.to ?? null,
      range.store ?? null,
      !!range.refresh,
      scheduled,
    ],
  );
  return rows;
}

// A good prior report survives an incomplete refresh. Legitimate differences
// between daily and hourly totals are retained verbatim for later reconciliation.
export function reconcileHours(
  batch: PlumHourlyBatch,
  candidates: Candidate[],
) {
  const key = (r: PlumHourlyRequest) => r.storeKey + "/" + r.businessDate;
  const reports = new Map(batch.hourlyReports.map((r) => [key(r), r]));
  const errors = new Map(batch.hourlyErrors.map((r) => [key(r), r.reason]));
  return candidates.map((c) => {
    const report = reports.get(key(c));
    let error = errors.get(key(c)) ?? null;
    if (!report && !error) throw Error("Missing hourly result");
    if (report) {
      if (c.siteId && c.siteId !== String(report.siteId))
        error = "site_changed";
      else if (
        c.hasActivity &&
        !report.hours.some((h) => h.checks || h.netCents)
      )
        error = "unexpected_zero";
      else if (
        c.priorHours?.some((hour) => !report.hours.some((h) => h.hour === hour))
      )
        error = "missing_hours";
    }
    return {
      storeId: c.storeId,
      storeKey: c.storeKey,
      businessDate: c.businessDate,
      siteId: error ? null : report?.siteId,
      hours: error ? null : report?.hours,
      error,
    };
  });
}

async function saveBatch(
  db: Pool,
  brand: string,
  lease: string,
  batch: PlumHourlyBatch,
  rows: ReturnType<typeof reconcileHours>,
) {
  // Recheck routing at write time after network access. A host failure never
  // invokes this statement, so no store-days get marked complete on an outage.
  const result = await db.query(
    `
 INSERT INTO public.plum_hourly_reports AS prev
   (brand_key,store_id,business_date,site_id,hours,scraped_at,last_error,failure_count)
 SELECT c.brand_key,c.store_id,c.business_date,x."siteId",x.hours,
   CASE WHEN x.hours IS NOT NULL THEN $3::timestamptz END,x.error,(x.error IS NOT NULL)::integer
 FROM jsonb_to_recordset($4) x("storeId" bigint,"storeKey" text,"businessDate" date,"siteId" bigint,hours jsonb,error text)
 JOIN public.pos_daily_store_sales_canonical c ON c.brand_key=$1 AND c.store_id=x."storeId" AND c.business_date=x."businessDate"
 JOIN public.stores s ON s.id=c.store_id AND s.brand_key=c.brand_key AND ltrim(s.store_key,'0')=x."storeKey"
 JOIN public.plum_hourly_jobs j ON j.brand_key=c.brand_key AND j.lease_id=$2 AND j.lease_until>now()
 WHERE ${routed(brand)}
 ON CONFLICT(brand_key,store_id,business_date) DO UPDATE SET
   attempted_at=now(),last_error=excluded.last_error,
   failure_count=CASE WHEN excluded.last_error IS NULL THEN 0 ELSE prev.failure_count+1 END,
   site_id=coalesce(excluded.site_id,prev.site_id),
   hours=coalesce(excluded.hours,prev.hours),
   scraped_at=coalesce(excluded.scraped_at,prev.scraped_at)
 WHERE prev.scraped_at IS NULL OR excluded.scraped_at IS NULL OR excluded.scraped_at>=prev.scraped_at
 `,
    [brand, lease, batch.generatedAt, JSON.stringify(rows)],
  );
  if (result.rowCount !== rows.length)
    throw Error("Hourly lease, mapping, routing or timestamp changed");
}

export function nextBatch(candidates: Candidate[]) {
  const head = candidates[0];
  if (!head) return [];
  // Collect recent dates across stores first. Group deep history by store so
  // the Plum host can reuse connections without changing sites concurrently.
  return candidates
    .filter((c) => (head.recent ? c.recent : c.storeId === head.storeId))
    .slice(0, batchSize);
}

// During initial activation, require known older and recent store-days to
// match independently reported sales and checks before releasing the backlog.
async function runPilot(
  db: Pool,
  adapter: Adapter,
  lease: string,
  pilot: PlumHourlyRequest[],
) {
  if (pilot.length < 2 || new Set(pilot.map((p) => p.businessDate)).size < 2)
    throw Error("Missing hourly pilot dates");
  const candidates = await hourlyCandidates(
    db,
    adapter.brand,
    { refresh: true },
    false,
  );
  const selected = pilot.map((p) => {
    const row = candidates.find(
      (c) => c.storeKey === p.storeKey && c.businessDate === p.businessDate,
    );
    if (!row || !row.hasActivity) throw Error("Pilot store-day unavailable");
    return row;
  });
  const batch = await adapter.fetch(pilot);
  const rows = reconcileHours(batch, selected);
  for (const [i, row] of rows.entries()) {
    const { hours } = row;
    if (
      !hours ||
      hours.reduce((sum, h) => sum + h.checks, 0) !== selected[i].checks ||
      String(hours.reduce((sum, h) => sum + h.netCents, 0)) !==
        selected[i].netCents
    )
      return false;
  }
  await saveBatch(db, adapter.brand, lease, batch, rows);
  await db.query(
    "UPDATE public.plum_hourly_jobs SET verified_at=now() WHERE brand_key=$1 AND lease_id=$2",
    [adapter.brand, lease],
  );
  return true;
}

export async function collectHourly(
  adapter: Adapter,
  range: Range,
  scheduled: boolean,
  db: Pool = pool,
) {
  const { brand } = adapter;
  const lease = randomUUID();
  const claim = await db.query(
    `
 UPDATE public.plum_hourly_jobs j SET lease_id=$2, lease_until=now()+interval '45 minutes'
 FROM public.plum_ingestion_configs cfg
 WHERE j.brand_key=$1 AND cfg.brand_key=j.brand_key
 AND (lease_until IS NULL OR lease_until<now())
 AND (NOT $3 OR (j.enabled AND cfg.enabled AND next_run_at<=now()
   AND (now() AT TIME ZONE cfg.schedule_timezone)::time>=time '04:30'))
 AND NOT EXISTS (SELECT FROM public.plum_ingestion_runs WHERE status='running'
    AND started_at>now()-interval '1 hour') RETURNING j.verified_at,j.pilot`,
    [brand, lease, scheduled],
  );
  if (!claim.rowCount) return { status: "deferred", delay: 60 };
  let status = "failed",
    delay = 1800;
  try {
    if (scheduled && !claim.rows[0].verified_at) {
      const ok = await runPilot(db, adapter, lease, claim.rows[0].pilot);
      status = ok ? "pilot_passed" : "pilot_mismatch";
      delay = ok ? 5 : 3600;
      return { status, delay };
    }
    const candidates = nextBatch(
      await hourlyCandidates(db, brand, range, scheduled),
    );
    if (!candidates.length) {
      status = "no_due_work";
      delay = 900;
      return { status, delay };
    }
    const batch = await adapter.fetch(
      candidates.map(({ storeKey, businessDate }) => ({
        storeKey,
        businessDate,
      })),
    );
    const rows = reconcileHours(batch, candidates);
    await saveBatch(db, brand, lease, batch, rows);
    const errors = rows.filter((r) => r.error);
    status = errors.length ? "partial" : "succeeded";
    // Keep the site/date cooldown for malformed reports. Pause the whole
    // queue only on transport failure or a batch-wide format problem.
    delay =
      errors.some((r) => r.error === "request_failed") ||
      (errors.every((r) => r.error === "invalid_report") &&
        errors.length === rows.length)
        ? 900
        : 2;
    return {
      status,
      delay,
      stored: rows.length - errors.length,
      errors: errors.map(({ storeKey, businessDate, error }) => ({
        storeKey,
        businessDate,
        error,
      })),
    };
  } finally {
    await db.query(
      `UPDATE public.plum_hourly_jobs SET lease_id=NULL,lease_until=NULL,
     last_status=$3,last_finished_at=now(), next_run_at=now()+make_interval(secs=>$4)
     WHERE brand_key=$1 AND lease_id=$2`,
      [brand, lease, status, delay],
    );
  }
}

// Independent of daily run completion and invoice delivery. The existing Plum
// scheduler owns start/stop. A crash releases the lease by expiry on restart.
export function startHourlyCollector(adapter: Adapter = rustyHourly) {
  let stopped = false;
  async function tick() {
    let delay = 900;
    try {
      const result = await collectHourly(adapter, {}, true);
      delay = result.delay;
      if (result.status !== "deferred")
        console.log("[plum-hourly]", adapter.brand, JSON.stringify(result));
    } catch {
      console.error(
        "[plum-hourly]",
        adapter.brand,
        "collection failed, will retry",
      );
    }
    if (!stopped) timer = setTimeout(tick, delay * 1000).unref();
  }
  let timer = setTimeout(tick, 10000).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
