-- Apply with src/scripts/salesHistory/import.ts inside its transaction.
-- Private shadow reporting only. Leave store rosters, application tables,
-- production grants and existing report readers unchanged.
CREATE SCHEMA sales_history;
REVOKE ALL ON SCHEMA sales_history FROM PUBLIC;

-- Control totals are separate from daily facts. A null daily_rows means that
-- we have the summary, but have not collected the underlying days.
CREATE TABLE sales_history.par_period (
  store_number text NOT NULL CHECK (store_number ~ '^[1-9][0-9]*$'),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  store_name text NOT NULL,
  par_location_code text NOT NULL,
  trans_count integer NOT NULL CHECK (trans_count >= 0),
  gross_sales_cents bigint NOT NULL,
  net_sales_cents bigint NOT NULL,
  daily_rows integer CHECK (daily_rows BETWEEN 1 AND period_end - period_start + 1),
  hourly_net_cents bigint,
  hourly_orders integer,
  CHECK ((hourly_orders IS NULL) = (hourly_net_cents IS NULL)),
  PRIMARY KEY (store_number, period_start, period_end)
);
CREATE TABLE sales_history.par_period_hour (
  store_number text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  hour integer NOT NULL CHECK (hour BETWEEN 0 AND 23),
  net_sales_cents bigint NOT NULL,
  guests integer NOT NULL CHECK (guests >= 0),
  orders integer NOT NULL CHECK (orders >= 0),
  PRIMARY KEY (store_number, period_start, period_end, hour),
  FOREIGN KEY (store_number, period_start, period_end)
    REFERENCES sales_history.par_period
);
CREATE TABLE sales_history.par_daily (
  store_number text NOT NULL CHECK (store_number ~ '^[1-9][0-9]*$'),
  business_date date NOT NULL,
  store_name text NOT NULL,
  par_location_code text NOT NULL,
  trans_count integer NOT NULL CHECK (trans_count >= 0),
  gross_sales_cents bigint NOT NULL,
  net_sales_cents bigint NOT NULL,
  PRIMARY KEY (store_number, business_date)
);

-- One reviewed interval per restaurant in this archive. No foreign key to
-- the live directory: these records should never block a store change.
CREATE TABLE sales_history.par_store_map (
  store_number text PRIMARY KEY,
  store_id bigint NOT NULL UNIQUE,
  valid_from date NOT NULL,
  valid_through date CHECK (valid_through >= valid_from)
);

-- The same eligibility predicate is used by the MOOYAH daily/weekly reports.
CREATE VIEW sales_history.mooyah_plum_daily WITH (security_invoker=true) AS
SELECT brand_key,store_id,business_date,round(net_sales*100)::bigint AS net_sales_cents,
       round(gross_sales*100)::bigint AS gross_sales_cents,round(tax*100)::bigint AS tax_cents,
       trans_count,source AS sales_source,source AS traffic_source
FROM public.plum_daily_store_sales
WHERE brand_key='mooyah' AND source='plum_pos'
  AND (NOT no_data OR (net_sales=0 AND gross_sales=0 AND tax=0 AND trans_count=0));

-- Never conflate a missing store with one reporting zero sales. Preserve
-- overlapping PAR records for review without overwriting a published day.
CREATE VIEW sales_history.par_review WITH (security_invoker=true) AS
SELECT d.*,s.id AS store_id,p.net_sales_cents AS plum_net_sales_cents,
       p.trans_count AS plum_trans_count,
       CASE WHEN s.id IS NULL THEN 'unmapped'
            WHEN p.store_id IS NOT NULL THEN 'overlap'
            ELSE 'included' END AS disposition
FROM sales_history.par_daily d
LEFT JOIN sales_history.par_store_map m
  ON m.store_number=d.store_number AND d.business_date>=m.valid_from
  AND (m.valid_through IS NULL OR d.business_date<=m.valid_through)
LEFT JOIN public.stores s ON s.id=m.store_id AND s.brand_key='mooyah'
  AND ltrim(s.store_key,'0')=m.store_number
LEFT JOIN sales_history.mooyah_plum_daily p
  ON p.store_id=s.id AND p.business_date=d.business_date;

-- Keep the two fields independent. Dunn has per-metric sources. Rusty
-- overrides are also field-specific, including explicit zero overrides.
CREATE VIEW sales_history.sales_daily WITH (security_invoker=true) AS
SELECT brand_key,store_id,business_date,round(net_sales*100)::bigint AS net_sales_cents,
       round(gross_sales*100)::bigint AS gross_sales_cents,round(tax*100)::bigint AS tax_cents,
       trans_count,net_sales_source AS sales_source,trans_count_source AS traffic_source
FROM public.dunn_daily_store_sales WHERE brand_key='dunn_brothers'
UNION ALL
SELECT p.brand_key,p.store_id,p.business_date,round(coalesce(o.net_sales,p.net_sales)*100)::bigint,
       round(p.gross_sales*100)::bigint,round(p.tax*100)::bigint,
       CASE WHEN o.trans_count IS NOT NULL THEN greatest(o.trans_count,0)
            WHEN fb.check_count IS NOT NULL THEN fb.check_count ELSE greatest(0,p.trans_count) END,
       CASE WHEN o.net_sales IS NOT NULL THEN 'historical_override' ELSE p.source_system END,
       CASE WHEN o.trans_count IS NOT NULL THEN 'historical_override'
            WHEN fb.check_count IS NOT NULL THEN 'serving_fact_store_day' ELSE p.source_system END
FROM public.pos_daily_store_sales_canonical p
LEFT JOIN public.rusty_daily_store_sales_overrides o
  ON (o.brand_key,o.store_id,o.business_date)=(p.brand_key,p.store_id,p.business_date) AND o.active
LEFT JOIN serving.fact_store_day fb
  ON (fb.brand_key,fb.store_id,fb.business_date)=(p.brand_key,p.store_id,p.business_date)
  AND p.source_system='plum_pos' AND p.trans_count<=0
  AND coalesce(o.net_sales,p.net_sales)>0 AND fb.check_count>0
WHERE p.brand_key='rusty_taco' AND (NOT p.no_data OR o.net_sales IS NOT NULL OR o.trans_count IS NOT NULL)
UNION ALL
SELECT * FROM sales_history.mooyah_plum_daily
UNION ALL
SELECT 'mooyah',store_id,business_date,net_sales_cents,gross_sales_cents,NULL::bigint,
       trans_count,'par_pos','par_pos'
FROM sales_history.par_review WHERE disposition='included';

-- Route whole business dates. Never fill an omitted native hour with a
-- different feed. Hour 24+ belongs to its original business date.
CREATE VIEW sales_history.sales_hourly WITH (security_invoker=true) AS
WITH toast AS (
  SELECT store_id,effective_start_date AS starts,coalesce(effective_end_date,'infinity'::date) AS ends
  FROM public.pos_store_source_periods
  WHERE enabled AND brand_key='rusty_taco' AND source_system='toast_pos'
)
SELECT f.brand_key,f.store_id,f.business_date,f.hour_of_day::integer AS hour,
       coalesce(f.net_sales_cents,0)::bigint AS net_sales_cents,coalesce(f.check_count,0) AS trans_count,
       'fact_store_hour'::text AS sales_source,'fact_store_hour'::text AS traffic_source
FROM serving.fact_store_hour f
WHERE f.brand_key IN ('rusty_taco','dunn_brothers')
  AND NOT EXISTS (SELECT FROM toast t WHERE f.brand_key='rusty_taco' AND t.store_id=f.store_id
                  AND f.business_date BETWEEN t.starts AND t.ends)
  AND NOT EXISTS (SELECT FROM public.plum_hourly_reports r
                  WHERE r.brand_key='rusty_taco' AND r.brand_key=f.brand_key
                    AND r.store_id=f.store_id AND r.business_date=f.business_date AND r.hours IS NOT NULL)
UNION ALL
SELECT h.brand_key,h.store_id,h.business_date,h.hour,round(h.net_sales*100)::bigint,
       h.trans_count,'plum_pos','plum_pos'
FROM public.plum_hourly_sales h
WHERE h.brand_key='rusty_taco' AND NOT EXISTS (
  SELECT FROM toast t WHERE t.store_id=h.store_id AND h.business_date BETWEEN t.starts AND t.ends)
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

REVOKE ALL ON ALL TABLES IN SCHEMA sales_history FROM PUBLIC;
