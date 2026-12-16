-- Private reporting only. A reviewed transition gives dated PAR reports
-- precedence until the first business day on Plum. Unreviewed stores keep
-- their existing source selection. The raw reports are never edited.
ALTER TABLE sales_history.par_store_map ADD COLUMN plum_start_date date
  CHECK (plum_start_date IS NULL OR (valid_through IS NOT NULL AND valid_through < plum_start_date));

UPDATE sales_history.par_store_map m SET plum_start_date=DATE '2026-01-21'
FROM public.stores s
WHERE s.brand_key='mooyah' AND s.id=m.store_id AND ltrim(s.store_key,'0')=m.store_number
  AND m.store_number='257' AND m.valid_from=DATE '2026-01-01' AND m.valid_through=DATE '2026-01-20';

-- Eligibility is independent of selection, so the audit still shows the
-- original zero-dollar Plum amounts and check counts on the five overlaps.
CREATE VIEW sales_history.mooyah_plum_reports WITH (security_invoker=true) AS
SELECT brand_key,store_id,business_date,round(net_sales*100)::bigint AS net_sales_cents,
       round(gross_sales*100)::bigint AS gross_sales_cents,round(tax*100)::bigint AS tax_cents,
       trans_count,source AS sales_source,source AS traffic_source
FROM public.plum_daily_store_sales
WHERE brand_key='mooyah' AND source='plum_pos'
  AND (NOT no_data OR (net_sales=0 AND gross_sales=0 AND tax=0 AND trans_count=0));
REVOKE ALL ON sales_history.mooyah_plum_reports FROM PUBLIC;

CREATE OR REPLACE VIEW sales_history.par_review WITH (security_invoker=true) AS
SELECT d.*,s.id AS store_id,p.net_sales_cents AS plum_net_sales_cents,
       p.trans_count AS plum_trans_count,
       CASE WHEN s.id IS NULL THEN 'unmapped'
            WHEN d.business_date<m.plum_start_date THEN 'included'
            WHEN p.store_id IS NOT NULL THEN 'overlap'
            ELSE 'included' END AS disposition
FROM sales_history.par_daily d
LEFT JOIN sales_history.par_store_map m
  ON m.store_number=d.store_number AND d.business_date>=m.valid_from
  AND (m.valid_through IS NULL OR d.business_date<=m.valid_through)
LEFT JOIN public.stores s ON s.id=m.store_id AND s.brand_key='mooyah'
  AND ltrim(s.store_key,'0')=m.store_number
LEFT JOIN sales_history.mooyah_plum_reports p
  ON p.store_id=s.id AND p.business_date=d.business_date;

-- Only exclude a Plum row when the same key has a selected PAR row.
CREATE OR REPLACE VIEW sales_history.mooyah_plum_daily WITH (security_invoker=true) AS
SELECT p.* FROM sales_history.mooyah_plum_reports p
WHERE NOT EXISTS (
  SELECT FROM sales_history.par_review r
  WHERE r.store_id=p.store_id AND r.business_date=p.business_date AND r.disposition='included'
);
