import { pool } from "../../config/db";
import type { PlumSessionPayload } from "./rustyPlumProxy.service";

export function parseMooyahRevenueCenters(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 1000) return [];
  const names = new Set<string>();
  const rows: { name: string; netCents: number; checks: number }[] = [];
  for (const raw of value) {
    if (!raw || typeof raw.name !== "string") return [];
    const name = raw.name.trim();
    if (
      !name ||
      name.length > 160 ||
      names.has(name) ||
      !Number.isSafeInteger(raw.netCents) ||
      !Number.isSafeInteger(raw.checks) ||
      raw.checks < 0
    )
      return [];
    names.add(name);
    rows.push({ name, netCents: raw.netCents, checks: raw.checks });
  }
  return rows;
}

export function mooyahRevenueCenterRecords(
  payload: PlumSessionPayload,
  verified: { storeKey: string; storeId: number; businessDate: string }[],
) {
  const stores = new Map(
    verified.map((s) => [s.storeKey + "/" + s.businessDate, s.storeId]),
  );
  return payload.stores.flatMap((row) => {
    if (
      row.org !== "mooyah" ||
      row.action_used !== "EOSiteCSGroup_weeklyCashReportData"
    )
      return [];
    const date = row.busiDate;
    const storeId = stores.get(
      row.store_id.replace(/^0+(?=\d)/, "") + "/" + date,
    );
    const centers = parseMooyahRevenueCenters(row.revenueCenters);
    return storeId && centers.length ? [{ storeId, date, centers }] : [];
  });
}

export async function saveMooyahRevenueCenters(
  runId: number,
  payload: PlumSessionPayload,
  verified: { storeKey: string; storeId: number; businessDate: string }[],
  missingOnly = false,
) {
  const records = mooyahRevenueCenterRecords(payload, verified);
  if (!records.length) return 0;
  const result = await pool.query(
    `INSERT INTO public.mooyah_plum_revenue_centers(store_id,business_date,source_run_id,scraped_at,centers)
    SELECT r."storeId",r.date,$1,$2::timestamptz,r.centers
    FROM jsonb_to_recordset($3) r("storeId" bigint,date date,centers jsonb)
    JOIN public.stores s ON s.id=r."storeId" AND s.brand_key='mooyah'
    JOIN (SELECT id FROM public.plum_ingestion_runs WHERE id=$1 AND brand_key='mooyah'
      AND status='running' AND finished_at IS NULL FOR SHARE) run ON true
    ON CONFLICT (store_id,business_date) ${
      missingOnly
        ? "DO NOTHING"
        : `DO UPDATE SET source_run_id=EXCLUDED.source_run_id,
      scraped_at=EXCLUDED.scraped_at,centers=EXCLUDED.centers
    WHERE (EXCLUDED.scraped_at,EXCLUDED.source_run_id) >=
      (mooyah_plum_revenue_centers.scraped_at,mooyah_plum_revenue_centers.source_run_id)`
    }`,
    [runId, payload.generatedAt, JSON.stringify(records)],
  );
  return result.rowCount ?? 0;
}
