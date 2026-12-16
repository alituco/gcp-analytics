-- A matching eligible Plum row can only be superseded during a reviewed
-- transition. Limit the anti-join to those dates instead of rebuilding the
-- entire PAR review (including a second Plum join) for each lookup.
-- 0102 requires a non-null valid_through for any reviewed transition.
CREATE OR REPLACE VIEW sales_history.mooyah_plum_daily WITH (security_invoker=true) AS
SELECT p.* FROM sales_history.mooyah_plum_reports p
WHERE NOT EXISTS (
  SELECT 1 FROM sales_history.par_store_map m
  JOIN public.stores s ON s.id=m.store_id AND s.brand_key='mooyah'
    AND ltrim(s.store_key,'0')=m.store_number
  JOIN sales_history.par_daily d ON d.store_number=m.store_number
    AND d.business_date>=m.valid_from AND d.business_date<=m.valid_through
    AND d.business_date<m.plum_start_date
  WHERE m.plum_start_date IS NOT NULL AND m.store_id=p.store_id
    AND d.business_date=p.business_date
);
