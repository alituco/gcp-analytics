-- Check the other monetary fields by key. The principal reconciliation owns
-- completeness, duplicate detection, net sales, checks and their sources.
WITH other_metrics AS (
  SELECT brand_key,store_id,business_date,round(gross_sales*100)::bigint AS gross_cents,
         round(tax*100)::bigint AS taxes
    FROM public.dunn_daily_store_sales WHERE brand_key='dunn_brothers'
  UNION ALL
  SELECT brand_key,store_id,business_date,round(gross_sales*100)::bigint,round(tax*100)::bigint
    FROM public.pos_daily_store_sales_canonical WHERE brand_key='rusty_taco'
  UNION ALL
  SELECT brand_key,store_id,business_date,round(gross_sales*100)::bigint,round(tax*100)::bigint
    FROM public.plum_daily_store_sales WHERE brand_key='mooyah' AND source='plum_pos'
    AND (NOT no_data OR (net_sales=0 AND gross_sales=0 AND tax=0 AND trans_count=0))
),
bad_daily AS (
  SELECT d.brand_key,d.store_id,d.business_date
  FROM sales_history.sales_daily d
  LEFT JOIN other_metrics m USING (brand_key,store_id,business_date)
  LEFT JOIN sales_history.par_store_map p ON d.brand_key='mooyah' AND d.store_id=p.store_id
  LEFT JOIN sales_history.par_daily a ON a.store_number=p.store_number AND a.business_date=d.business_date
  WHERE d.net_sales_cents IS NULL OR d.trans_count IS NULL
     OR CASE WHEN d.sales_source='par_pos' THEN
               d.tax_cents IS NOT NULL OR d.gross_sales_cents IS DISTINCT FROM a.gross_sales_cents
             ELSE m.store_id IS NULL OR (d.gross_sales_cents,d.tax_cents) IS DISTINCT FROM (m.gross_cents,m.taxes)
        END
),
unknown_stores AS (
  SELECT a.brand_key,a.store_id FROM (
    SELECT DISTINCT brand_key,store_id FROM sales_history.sales_daily
    UNION SELECT DISTINCT brand_key,store_id FROM sales_history.sales_hourly
  ) a LEFT JOIN public.stores s ON s.brand_key=a.brand_key AND s.id=a.store_id
  WHERE s.id IS NULL
)
SELECT (SELECT count(*)::int FROM bad_daily) AS bad_daily,
       (SELECT count(*)::int FROM unknown_stores) AS unknown_stores,
       (SELECT count(*)::int FROM sales_history.sales_hourly
         WHERE hour IS NULL OR trans_count IS NULL OR net_sales_cents IS NULL) AS missing_metrics,
       (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(n.nspacl) a
         WHERE n.nspname='sales_history' AND a.grantee<>n.nspowner) AS extra_schema_grants;
