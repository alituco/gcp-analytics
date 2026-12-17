-- Read-only, all brands before user-specific filters. Compare business dates
-- and business hours independently, retaining hours past midnight. A missing
-- key is distinct from a key with zero sales. NULL hour denotes a daily row.
WITH toast AS (
  SELECT store_id, effective_start_date AS first_day,
         coalesce(effective_end_date, 'infinity'::date) AS last_day
  FROM public.pos_store_source_periods
  WHERE brand_key = 'rusty_taco' AND source_system = 'toast_pos' AND enabled
), native AS (
  SELECT r.brand_key, r.store_id, r.business_date, r.hours
  FROM public.plum_hourly_reports r
  WHERE r.brand_key = 'rusty_taco' AND r.hours IS NOT NULL
    AND NOT EXISTS (
      SELECT FROM toast t WHERE t.store_id = r.store_id
        AND r.business_date BETWEEN t.first_day AND t.last_day
    )
  UNION ALL
  SELECT r.brand_key, r.store_id, r.business_date, r.hours
  FROM public.plum_hourly_reports r
  JOIN public.dunn_store_source_transitions d USING (brand_key, store_id)
  WHERE r.brand_key='dunn_brothers' AND r.business_date>=d.plum_start_date
    AND jsonb_array_length(r.hours)>=24
), rusty AS (
  -- Mirror getRustyAuthoritativeDailySalesTrafficForDates and resolveRustyDailyTraffic.
  SELECT c.brand_key, c.store_id, c.business_date,
         coalesce(o.net_sales, c.net_sales) AS net_sales,
         CASE WHEN o.net_sales IS NOT NULL THEN 'historical_override'
              ELSE c.source_system END AS sales_source,
         o.trans_count AS override_count, c.trans_count, c.source_system,
         CASE WHEN c.source_system = 'plum_pos' AND coalesce(o.net_sales, c.net_sales) > 0
                   AND f.check_count > 0 THEN f.check_count END AS fallback_count
  FROM public.pos_daily_store_sales_canonical c
  LEFT JOIN public.rusty_daily_store_sales_overrides o
    ON (c.brand_key, c.store_id, c.business_date) = (o.brand_key, o.store_id, o.business_date)
    AND o.active
  LEFT JOIN serving.fact_store_day f
    ON (c.brand_key, c.store_id, c.business_date) = (f.brand_key, f.store_id, f.business_date)
  WHERE c.brand_key = 'rusty_taco'
    AND (NOT c.no_data OR o.net_sales IS NOT NULL OR o.trans_count IS NOT NULL)
), published AS (
  SELECT brand_key, store_id, business_date, NULL::int AS hour,
         round(net_sales * 100)::bigint AS cents,
         CASE WHEN override_count IS NOT NULL THEN greatest(0, override_count)
              WHEN trans_count > 0 THEN trans_count ELSE coalesce(fallback_count, 0) END AS checks,
         sales_source,
         CASE WHEN override_count IS NOT NULL THEN 'historical_override'
              WHEN trans_count > 0 OR fallback_count IS NULL THEN source_system
              ELSE 'serving_fact_store_day' END AS traffic_source,
         false AS retired
  FROM rusty
  UNION ALL
  SELECT brand_key, store_id, business_date, NULL, round(net_sales * 100)::bigint,
         trans_count, net_sales_source, trans_count_source, false
  FROM public.dunn_daily_store_sales WHERE brand_key = 'dunn_brothers'
  UNION ALL
  SELECT brand_key, store_id, business_date, NULL, round(net_sales * 100)::bigint,
         trans_count, source, source, false
  FROM public.plum_daily_store_sales
  WHERE brand_key = 'mooyah' AND source = 'plum_pos'
    AND (NOT no_data OR (net_sales = 0 AND gross_sales = 0 AND tax = 0 AND trans_count = 0))
  UNION ALL
  -- Retire the entire legacy store-day, including hours absent in native bins.
  SELECT h.brand_key, h.store_id, h.business_date, h.hour_of_day,
         coalesce(h.net_sales_cents, 0), coalesce(h.check_count, 0),
         'fact_store_hour', 'fact_store_hour', n.store_id IS NOT NULL
  FROM serving.fact_store_hour h
  LEFT JOIN native n ON h.brand_key = n.brand_key AND h.store_id = n.store_id
    AND h.business_date = n.business_date
  WHERE h.brand_key IN ('dunn_brothers', 'rusty_taco') AND NOT EXISTS (
    SELECT FROM toast t WHERE h.brand_key = 'rusty_taco' AND h.store_id = t.store_id
      AND h.business_date BETWEEN t.first_day AND t.last_day
  )
  UNION ALL
  SELECT h.brand_key, h.store_id, h.business_date, h.hour_index,
         round(coalesce(h.net_sales, 0) * 100)::bigint, coalesce(h.trans_count, 0),
         'toast_pos', 'toast_pos', false
  FROM public.toast_hourly_store_metrics h
  WHERE h.brand_key = 'rusty_taco' AND EXISTS (
    SELECT FROM toast t WHERE h.store_id = t.store_id AND h.business_date BETWEEN t.first_day AND t.last_day
  )
  UNION ALL
  SELECT 'mooyah', store_id, business_date, hour, round(net_sales * 100)::bigint,
         trans_count, 'plum_pos', 'plum_pos', false
  FROM public.mooyah_plum_hourly_sales
), versions AS (
  -- Reconstruct eligible changes directly from source records. Compare by
  -- key across all three versions so even missing additions are detected.
  SELECT 'old' AS version, p.* FROM published p
  UNION ALL
  SELECT 'import', n.brand_key, n.store_id, n.business_date, b.hour,
         b."netCents", b.checks, 'plum_pos', 'plum_pos', false
  FROM native n CROSS JOIN LATERAL jsonb_to_recordset(n.hours)
    AS b(hour integer, "netCents" bigint, checks integer)
  UNION ALL
  SELECT 'import', 'mooyah', m.store_id, d.business_date, NULL,
         d.net_sales_cents, d.trans_count, 'par_pos', 'par_pos',
         -- Independent replay of the single approved cutover. Older archive
         -- installs have no plum_start_date column and keep Plum priority.
         d.store_number='257' AND d.business_date < DATE '2026-01-21'
           AND (to_jsonb(m)->>'plum_start_date')::date IS NOT DISTINCT FROM DATE '2026-01-21'
  FROM sales_history.par_daily d JOIN sales_history.par_store_map m
    ON d.store_number = m.store_number AND d.business_date >= m.valid_from
    AND (m.valid_through IS NULL OR d.business_date <= m.valid_through)
  UNION ALL
  SELECT 'new', brand_key, store_id, business_date, NULL, net_sales_cents, trans_count,
         sales_source, traffic_source, false
  FROM sales_history.sales_daily
  UNION ALL
  SELECT 'new', brand_key, store_id, business_date, hour, net_sales_cents, trans_count,
         sales_source, traffic_source, false
  FROM sales_history.sales_hourly
), per_key AS (
  SELECT brand_key, store_id, business_date, hour, bool_or(retired) AS retired,
         count(*) FILTER (WHERE version = 'old') AS old_n,
         count(*) FILTER (WHERE version = 'import') AS import_n,
         count(*) FILTER (WHERE version = 'new') AS new_n,
         max(cents) FILTER (WHERE version = 'old') AS old_cents,
         max(checks) FILTER (WHERE version = 'old') AS old_checks,
         max(cents) FILTER (WHERE version = 'import') AS import_cents,
         max(checks) FILTER (WHERE version = 'import') AS import_checks,
         max(cents) FILTER (WHERE version = 'new') AS new_cents,
         max(checks) FILTER (WHERE version = 'new') AS new_checks,
         max(sales_source) FILTER (WHERE version = 'old') AS old_sales,
         max(traffic_source) FILTER (WHERE version = 'old') AS old_traffic,
         max(sales_source) FILTER (WHERE version = 'import') AS import_sales,
         max(traffic_source) FILTER (WHERE version = 'import') AS import_traffic,
         max(sales_source) FILTER (WHERE version = 'new') AS new_sales,
         max(traffic_source) FILTER (WHERE version = 'new') AS new_traffic
  FROM versions
  GROUP BY brand_key, store_id, business_date, hour
), compared AS (
  SELECT *,
         CASE WHEN hour IS NULL THEN 'daily' ELSE 'hourly' END AS grain,
         CASE WHEN new_n = 0 AND old_n > 0 THEN 'missing'
              WHEN new_n > 0 AND old_n = 0 THEN 'added'
              WHEN new_n > 0 AND (old_cents, old_checks) IS DISTINCT FROM (new_cents, new_checks) THEN 'mismatched'
              WHEN new_n > 0 THEN 'matched' END AS outcome,
         -- A prior row can only be retired by a native Rusty report
         -- or a reviewed PAR day preceding the Plum cutover.
         retired OR (old_n = 0 AND import_n > 0) AS use_import
  FROM per_key
), validated AS (
  SELECT *,
         old_n > 1 OR import_n > 1 OR new_n > 1 OR
         CASE WHEN use_import THEN
                (new_n, new_cents, new_checks, new_sales, new_traffic) IS DISTINCT FROM
                (import_n, import_cents, import_checks, import_sales, import_traffic)
              ELSE
                (new_n, new_cents, new_checks, new_sales, new_traffic) IS DISTINCT FROM
                (old_n, old_cents, old_checks, old_sales, old_traffic)
         END AS unexpected
  FROM compared
)
SELECT brand_key, grain, sum(old_n)::bigint AS existing_rows, sum(new_n)::bigint AS new_rows,
       count(*) FILTER (WHERE outcome = 'matched') AS matched,
       count(*) FILTER (WHERE outcome = 'missing') AS missing,
       count(*) FILTER (WHERE outcome = 'mismatched') AS mismatched,
       count(*) FILTER (WHERE outcome = 'added') AS added,
       count(*) FILTER (WHERE NOT unexpected AND retired AND grain = 'hourly' AND outcome = 'missing') AS native_removed,
       count(*) FILTER (WHERE NOT unexpected AND retired AND grain = 'hourly' AND outcome = 'mismatched') AS native_changed,
       count(*) FILTER (WHERE NOT unexpected AND use_import AND grain = 'hourly' AND outcome = 'added') AS native_added,
       count(*) FILTER (WHERE NOT unexpected AND use_import AND grain = 'daily' AND outcome = 'added') AS par_added,
       count(*) FILTER (WHERE NOT unexpected AND use_import AND grain = 'daily' AND old_n = 1 AND import_n = 1) AS par_replaced,
       count(*) FILTER (WHERE old_n > 1 OR import_n > 1 OR new_n > 1) AS duplicate_keys,
       count(*) FILTER (WHERE unexpected) AS unexpected
FROM validated
GROUP BY brand_key, grain
ORDER BY brand_key, grain;
