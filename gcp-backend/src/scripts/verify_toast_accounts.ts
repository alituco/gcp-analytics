// This smoke test never invokes the ingestion scheduler or sends a report.
// Compare new, authenticated Toast responses against a closed day in Postgres.
import { pool } from "../config/db";
import { resolvePosStoreRoutesForDate } from "../repositories/toastIngestion.repo";
import {
  effectiveReportLocationToken,
  matchesToastSelection,
  parseStoreReport,
} from "../services/toast/toastIngestion.service";
import {
  runToastDailyMetrics,
  ToastHostError,
} from "../services/toast/toastMetricsProxy.service";

async function verify() {
  const businessDate =
    process.argv[2] ??
    (
      await pool.query(
        `SELECT d.business_date::text AS closed_day
   FROM public.toast_daily_store_metrics d JOIN public.stores s ON s.id=d.store_id
   WHERE s.brand_key='rusty_taco' AND s.store_key IN ('3959','3973')
     AND d.business_date < (now() AT TIME ZONE 'America/New_York')::date
     AND d.complete_for_daily_sales AND NOT d.no_data
   GROUP BY d.business_date HAVING count(DISTINCT s.store_key)=2
   ORDER BY d.business_date DESC LIMIT 1`,
      )
    ).rows[0]?.closed_day;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) throw new Error();
  const routes = await resolvePosStoreRoutesForDate({
    brandKey: "rusty_taco",
    storeKeyNumbers: [3959, 3973],
    businessDate,
  });
  if (
    routes.map((r) => r.store_key).join(",") !== "3959,3973" ||
    routes[0].restaurant_guid === routes[1].restaurant_guid
  )
    throw new Error();
  for (const route of routes) {
    const token = effectiveReportLocationToken(route);
    if (
      !route.toast_enabled ||
      route.source_system !== "toast_pos" ||
      !route.restaurant_guid ||
      !route.management_set_guid ||
      !route.restaurant_set_guid ||
      !route.report_group_id ||
      !token
    )
      throw new Error();
    const { rows } = await pool.query(
      `SELECT d.net_sales::text sales,d.trans_count,
       (SELECT jsonb_agg(jsonb_build_array(h.hour_index,h.net_sales::text,h.trans_count) ORDER BY h.hour_index)
          FROM public.toast_hourly_store_metrics h WHERE h.store_id=d.store_id AND h.business_date=d.business_date) hours
        FROM public.toast_daily_store_metrics d WHERE d.store_id=$1 AND d.brand_key='rusty_taco'
          AND d.business_date=$2::date AND d.business_date < (now() AT TIME ZONE 'America/New_York')::date
          AND d.complete_for_daily_sales AND NOT d.no_data`,
      [route.store_id, businessDate],
    );
    if (rows.length !== 1 || !rows[0].hours?.length) throw new Error();
    console.log(
      "Checking closed day",
      businessDate,
      "for store",
      route.store_key,
    );
    const payload = await runToastDailyMetrics({
      businessDates: [businessDate],
      storeKey: route.store_key,
      restaurantGuid: route.restaurant_guid,
      managementSetGuid: route.management_set_guid,
      restaurantSetGuid: route.restaurant_set_guid,
      reportGroupId: route.report_group_id,
      reportLocationToken: token,
      timeoutMs: 300000,
    });
    const [row] = payload.results;
    if (
      payload.storeKey !== route.store_key ||
      payload.results.length !== 1 ||
      row.businessDate !== businessDate ||
      !matchesToastSelection(route, row)
    )
      throw new Error();
    const parsed = parseStoreReport(route, row);
    if (
      !parsed.completeForDailySales ||
      parsed.netSales !== rows[0].sales ||
      parsed.transCount !== rows[0].trans_count ||
      JSON.stringify(
        parsed.hourly.map((h) => [h.hourIndex, h.netSales, h.transCount]),
      ) !== JSON.stringify(rows[0].hours)
    )
      throw new Error();
    console.log(
      "Verified Toast location, daily totals and all hourly sales and orders for",
      route.store_key,
    );
  }
}
void verify()
  .catch((e: unknown) => {
    console.error(
      e instanceof ToastHostError
        ? e.code
        : "Toast account or closed-day comparison failed",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
