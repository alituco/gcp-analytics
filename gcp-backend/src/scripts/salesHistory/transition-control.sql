-- Require both independent PAR totals, preserve the source records for all
-- overlaps and check that the first positive Plum day is unchanged.
WITH site AS (
  SELECT m.store_id FROM sales_history.par_store_map m
  JOIN public.stores s ON s.id=m.store_id AND s.brand_key='mooyah'
  WHERE m.store_number='257' AND ltrim(s.store_key,'0')='257'
    AND m.plum_start_date=DATE '2026-01-21'
), totals AS (
  SELECT count(*) AS days, sum(d.net_sales_cents) AS net,
         sum(d.gross_sales_cents) AS gross,sum(d.trans_count) AS checks
  FROM sales_history.sales_daily d JOIN site USING(store_id)
  WHERE d.brand_key='mooyah' AND d.business_date BETWEEN '2026-01-01' AND '2026-01-20'
    AND d.sales_source='par_pos' AND d.traffic_source='par_pos' AND d.tax_cents IS NULL
)
SELECT EXISTS (
  SELECT FROM totals t JOIN sales_history.par_period p ON p.store_number='257'
  WHERE p.period_start='2026-01-01' AND p.period_end='2026-12-10' AND t.days=p.daily_rows
    AND t.days=20 AND t.net=p.net_sales_cents AND t.net=p.hourly_net_cents
    AND t.gross=p.gross_sales_cents AND t.checks=p.trans_count AND t.checks=p.hourly_orders
) AS matches_par,
EXISTS (
  SELECT FROM sales_history.sales_daily d JOIN site USING(store_id)
  JOIN public.plum_daily_store_sales p USING(brand_key,store_id,business_date)
  WHERE d.brand_key='mooyah' AND d.business_date='2026-01-21'
    AND d.sales_source='plum_pos' AND d.traffic_source='plum_pos'
    AND d.net_sales_cents=p.net_sales*100 AND d.trans_count=p.trans_count AND p.net_sales>0
) AS matches_plum,
(SELECT count(*)::int FROM sales_history.par_review r JOIN site USING(store_id)
 WHERE disposition='included' AND plum_net_sales_cents=0 AND plum_trans_count IS NOT NULL) AS preserved;
