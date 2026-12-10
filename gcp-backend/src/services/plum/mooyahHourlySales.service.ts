import { pool } from "../../config/db";
import type { PlumSessionPayload } from "./rustyPlumProxy.service";

type NativeHour = { hour: number; netCents: number; checks: number };
export type NativeHourlyDay = {
  storeKey: string;
  businessDate: string;
  hours: NativeHour[];
};
export async function mooyahHourlyStoreKeys(): Promise<string[]> {
  const { rows } = await pool.query<{
    store_key: string;
  }>(`SELECT s.store_key FROM public.mooyah_sales_reporting_stores r
    JOIN public.stores s ON s.id=r.store_id WHERE s.brand_key='mooyah' ORDER BY s.store_key`);
  return rows.map((r) => r.store_key);
}

/** Plum's hourly dashboard is its own source. Its cash-report totals can
 * legitimately differ. Preserve signed cents, native indices and explicit zeros. */
export function nativeMooyahHourlyDays(
  payload: PlumSessionPayload,
  dates: string[],
  storeKeys: string[],
) {
  if (payload.reportType !== "mooyah_daily_sales")
    throw Error("Unexpected native hourly report brand/type");
  const allowedDates = new Set(dates),
    allowedKeys = new Set(storeKeys);
  const sitesByKey = new Map(
    payload.discoveredStores?.map((s) => [s.storeKey, new Set(s.siteIds)]) ??
      [],
  );
  const seen = new Set<string>(),
    days = new Map<string, NativeHourlyDay>();
  for (const raw of payload.hourlyReports ?? []) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const r = raw as Partial<NativeHourlyDay> & { siteId?: unknown };
    const storeKey = String(r.storeKey ?? ""),
      businessDate = String(r.businessDate ?? "");
    if (!allowedKeys.has(storeKey) || !allowedDates.has(businessDate)) continue;
    const key = storeKey + "/" + businessDate;
    if (seen.has(key)) {
      days.delete(key);
      continue;
    }
    seen.add(key);
    if (
      !sitesByKey.get(storeKey)?.has(String(r.siteId)) ||
      !Array.isArray(r.hours) ||
      !r.hours.length
    )
      continue;
    const used = new Set<number>();
    const hours: NativeHour[] = [];
    for (const h of r.hours) {
      if (
        !h ||
        !Number.isSafeInteger(h.hour) ||
        h.hour < 0 ||
        h.hour > 2147483647 ||
        used.has(h.hour) ||
        !Number.isSafeInteger(h.netCents) ||
        !Number.isSafeInteger(h.checks) ||
        h.checks < 0 ||
        h.checks > 2147483647
      )
        break;
      used.add(h.hour);
      hours.push({ hour: h.hour, netCents: h.netCents, checks: h.checks });
    }
    if (hours.length === r.hours.length)
      days.set(key, {
        storeKey,
        businessDate,
        hours: hours.sort((a, b) => a.hour - b.hour),
      });
  }
  return [...days.values()];
}

export async function saveMooyahNativeHours(
  runId: number,
  payload: PlumSessionPayload,
  dates: string[],
  storeKeys: string[],
) {
  const reports = nativeMooyahHourlyDays(payload, dates, storeKeys);
  return publishMooyahNativeHours(runId, reports, payload.generatedAt);
}

export function mooyahHourlySourceFailures(
  payload: PlumSessionPayload,
  dates: string[],
  storeKeys: string[],
  requestedDays?: ReadonlySet<string>,
) {
  if (!payload.hourlyReports)
    return storeKeys.map((storeKey) => ({
      storeKey,
      reason: "Plum did not return the requested hourly reports.",
    }));
  const issues = new Map<string, { storeKey: string; reason: string }>();
  for (const { storeKey, businessDate } of payload.hourlyErrors ?? []) {
    if (!storeKeys.includes(storeKey)) continue;
    const key = storeKey + "/" + (businessDate ?? "");
    if (
      businessDate &&
      (!dates.includes(businessDate) ||
        (requestedDays && !requestedDays.has(key)))
    )
      continue;
    issues.set(key, {
      storeKey,
      reason: businessDate
        ? `Plum hourly report could not be read for ${businessDate}.`
        : "Plum hourly report could not be read for this store.",
    });
  }
  return [...issues.values()];
}

export async function publishMooyahNativeHours(
  runId: number,
  reports: NativeHourlyDay[],
  generatedAt: string,
) {
  if (!reports.length) return 0;
  if (!Number.isFinite(Date.parse(generatedAt)))
    throw Error("Invalid native hourly report generation date");
  const { rowCount } = await pool.query(
    `
    INSERT INTO public.mooyah_plum_hourly_reports(store_id,business_date,source_run_id,scraped_at,hours)
    SELECT s.id,h."businessDate",$1,$2::timestamptz,h.hours
    FROM jsonb_to_recordset($3) h("storeKey" text,"businessDate" date,hours jsonb)
    JOIN public.stores s ON s.brand_key='mooyah' AND s.store_key=h."storeKey"
    JOIN public.mooyah_sales_reporting_stores eligible ON eligible.store_id=s.id
    JOIN (SELECT id FROM public.plum_ingestion_runs WHERE id=$1 AND brand_key='mooyah'
          AND status='running' AND finished_at IS NULL FOR SHARE) run ON true
    ON CONFLICT(store_id,business_date) DO UPDATE SET source_run_id=EXCLUDED.source_run_id,
      scraped_at=EXCLUDED.scraped_at,hours=EXCLUDED.hours
    WHERE (EXCLUDED.scraped_at,EXCLUDED.source_run_id) >=
          (mooyah_plum_hourly_reports.scraped_at,mooyah_plum_hourly_reports.source_run_id)
  `,
    [runId, generatedAt, JSON.stringify(reports)],
  );
  return rowCount ?? 0;
}

export async function recordMooyahHourlyFailure(
  runId: number,
  kind:
    | "hourly_source_failed"
    | "hourly_storage_failed"
    | "hourly_roster_failed",
) {
  console.warn(
    `[mooyah-plum-hourly] native report unavailable for run ${runId} (${kind})`,
  );
  try {
    await pool.query(
      "UPDATE public.plum_ingestion_runs SET mooyah_hourly_error=$2 WHERE id=$1 AND brand_key='mooyah' AND status='running'",
      [runId, kind],
    );
  } catch {
    console.warn(
      `[mooyah-plum-hourly] could not record error for run ${runId}`,
    );
  }
}
