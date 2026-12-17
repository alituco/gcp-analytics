-- Apply in a transaction after 0099 and 0100. Activation is a separate
-- operation after checking the host and a pair of independent pilot dates.
SET LOCAL lock_timeout = '3s';

INSERT INTO public.plum_hourly_jobs(brand_key, start_date)
SELECT 'dunn_brothers', min(plum_start_date)
FROM public.dunn_store_source_transitions WHERE brand_key='dunn_brothers'
HAVING min(plum_start_date) IS NOT NULL
ON CONFLICT (brand_key) DO NOTHING;

CREATE OR REPLACE VIEW sales_history.sales_hourly WITH (security_invoker=true) AS
WITH toast AS (
  SELECT store_id,effective_start_date AS starts,coalesce(effective_end_date,'infinity'::date) AS ends
  FROM public.pos_store_source_periods
  WHERE enabled AND brand_key='rusty_taco' AND source_system='toast_pos'
), native AS NOT MATERIALIZED (
  -- Select one entire report or keep the entire warehouse day. The collector
  -- verifies each index before storing it. Never infer a transition from dates
  -- in the canonical POS view, which also contains older Qu sales.
  SELECT r.brand_key, r.store_id, r.business_date, r.hours
  FROM public.plum_hourly_reports r
  WHERE r.hours IS NOT NULL AND (
    (r.brand_key='rusty_taco' AND NOT EXISTS (
       SELECT FROM toast t WHERE t.store_id=r.store_id AND r.business_date BETWEEN t.starts AND t.ends))
    OR (r.brand_key='dunn_brothers' AND jsonb_array_length(r.hours)>=24
        AND EXISTS (SELECT FROM public.dunn_store_source_transitions d
                    WHERE d.brand_key=r.brand_key AND d.store_id=r.store_id
                      AND r.business_date>=d.plum_start_date))
  )
)
SELECT f.brand_key,f.store_id,f.business_date,f.hour_of_day::integer AS hour,
       coalesce(f.net_sales_cents,0)::bigint AS net_sales_cents,coalesce(f.check_count,0) AS trans_count,
       'fact_store_hour'::text AS sales_source,'fact_store_hour'::text AS traffic_source
FROM serving.fact_store_hour f
WHERE f.brand_key IN ('rusty_taco','dunn_brothers')
  AND NOT EXISTS (SELECT FROM toast t WHERE f.brand_key='rusty_taco' AND t.store_id=f.store_id
                  AND f.business_date BETWEEN t.starts AND t.ends)
  AND NOT EXISTS (SELECT FROM native n WHERE n.brand_key=f.brand_key
                  AND n.store_id=f.store_id AND n.business_date=f.business_date)
UNION ALL
SELECT n.brand_key,n.store_id,n.business_date,h.hour,h."netCents",h.checks,'plum_pos','plum_pos'
FROM native n
CROSS JOIN LATERAL jsonb_to_recordset(n.hours) h(hour integer,"netCents" bigint,checks integer)
UNION ALL
SELECT h.brand_key,h.store_id,h.business_date,h.hour_index,round(coalesce(h.net_sales,0)*100)::bigint,
       coalesce(h.trans_count,0),'toast_pos','toast_pos'
FROM public.toast_hourly_store_metrics h
WHERE h.brand_key='rusty_taco' AND EXISTS (
  SELECT FROM toast t WHERE t.store_id=h.store_id AND h.business_date BETWEEN t.starts AND t.ends)
UNION ALL
SELECT 'mooyah',store_id,business_date,hour,round(net_sales*100)::bigint,
       trans_count,'plum_pos','plum_pos'
FROM public.mooyah_plum_hourly_sales;
