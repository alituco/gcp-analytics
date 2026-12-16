-- Compare every field on every day for all brands within the transaction.
WITH removed AS (TABLE pg_temp.prior_daily EXCEPT ALL TABLE sales_history.sales_daily),
added AS (TABLE sales_history.sales_daily EXCEPT ALL TABLE pg_temp.prior_daily),
changes AS (
  SELECT a.business_date,a.trans_count-r.trans_count AS checks_delta
  FROM added a JOIN removed r USING(brand_key,store_id,business_date)
  JOIN public.stores s ON s.id=a.store_id AND s.brand_key=a.brand_key
  JOIN sales_history.par_daily p ON p.store_number=ltrim(s.store_key,'0') AND p.business_date=a.business_date
  WHERE a.brand_key='mooyah' AND p.store_number='257'
    AND a.business_date IN ('2026-01-06','2026-01-07','2026-01-09','2026-01-11','2026-01-20')
    AND r.sales_source='plum_pos' AND r.traffic_source='plum_pos' AND r.net_sales_cents=0
    AND a.sales_source='par_pos' AND a.traffic_source='par_pos' AND a.tax_cents IS NULL
    AND (a.net_sales_cents,a.gross_sales_cents,a.trans_count)=(p.net_sales_cents,p.gross_sales_cents,p.trans_count)
)
SELECT (SELECT count(*)::int FROM removed) AS removed,
       (SELECT count(*)::int FROM added) AS added,
       count(DISTINCT business_date)::int AS replacements,
       sum(checks_delta)::int AS checks_delta
FROM changes;
