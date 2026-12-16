-- Verify registration before commit. No historical owner or franchisee
-- permissions may be inferred from a display label.
WITH registered AS (
  SELECT d.* FROM sales_history.store_directory d
  JOIN sales_history.par_store_profiles p ON d.store_id=p.store_id AND d.store_key=p.store_number
  JOIN public.stores s ON d.store_id=s.id
  JOIN public.franchisees f ON f.id=s.owner_franchisee_id
  WHERE d.brand_key='mooyah' AND d.operator_label IS NOT NULL
    AND f.name='Mooyah / Ownership Unconfirmed' AND NOT f.is_active
    AND d.is_active=(d.operating_status='active') AND NOT s.comp
), enrollments AS (
  SELECT store_id FROM public.store_ownership_periods
  UNION ALL SELECT store_id FROM public.franchisee_store_access
  UNION ALL SELECT store_id FROM public.membership_store_selections
  UNION ALL SELECT store_id FROM public.invitation_store_selections
  UNION ALL SELECT store_id FROM public.franchisee_invoice_store_settings
  UNION ALL SELECT store_id FROM public.franchisee_invoice_store_recipients
  UNION ALL SELECT store_id FROM public.report_delivery_config_stores
  UNION ALL SELECT store_id FROM public.mooyah_sales_reporting_stores
  UNION ALL SELECT store_id FROM public.plum_ingestion_store_configs
), linked AS (
  SELECT d.store_id,d.business_date,d.net_sales_cents,d.gross_sales_cents,d.trans_count
  FROM sales_history.sales_daily d JOIN registered r USING(brand_key,store_id)
  WHERE d.sales_source='par_pos' AND d.traffic_source='par_pos'
), expected AS (
  SELECT r.store_id,d.business_date,d.net_sales_cents,d.gross_sales_cents,d.trans_count
  FROM sales_history.par_daily d JOIN registered r ON d.store_number=r.store_key
), differences AS (
  (TABLE expected EXCEPT ALL TABLE linked)
  UNION ALL
  (TABLE linked EXCEPT ALL TABLE expected)
)
SELECT (SELECT count(*)::int FROM registered) AS registered,
       (SELECT count(*)::int FROM registered WHERE is_active) AS active,
       (SELECT store_key FROM registered WHERE operating_status='temporarily_closed') AS temporary,
       (SELECT store_key FROM registered WHERE operating_status='permanently_closed') AS permanent,
       (SELECT count(*)::int FROM enrollments JOIN registered USING(store_id)) AS enrollments,
       (SELECT count(*)::int FROM linked) AS days,
       (SELECT count(*)::int FROM differences) AS differences;
