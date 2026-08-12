BEGIN;

CREATE TEMP TABLE dunn_hudson_sales_overrides (
  business_date date PRIMARY KEY,
  net_sales numeric(18, 2) NOT NULL
) ON COMMIT DROP;

INSERT INTO dunn_hudson_sales_overrides (business_date, net_sales)
VALUES
  (DATE '2026-01-08', 1516.28),
  (DATE '2026-01-09', 1732.84),
  (DATE '2026-01-22', 1719.01),
  (DATE '2026-01-23', 1309.77),
  (DATE '2026-01-25', 1477.05),
  (DATE '2026-01-27', 1534.25),
  (DATE '2026-02-07', 2219.10),
  (DATE '2026-02-11', 1741.84),
  (DATE '2026-02-22', 1503.14);

DO $$
DECLARE
  matched_rows integer;
BEGIN
  SELECT count(*)
  INTO matched_rows
  FROM dunn_hudson_sales_overrides overrides
  JOIN public.stores stores
    ON stores.brand_key = 'dunn_brothers'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer = 52
  JOIN public.dunn_daily_store_sales final
    ON final.brand_key = stores.brand_key
   AND final.store_id = stores.id
   AND final.business_date = overrides.business_date;

  IF matched_rows <> 9 THEN
    RAISE EXCEPTION
      'Expected all 9 Hudson store-days for the manual-report alignment, found %',
      matched_rows;
  END IF;
END
$$;

INSERT INTO public.dunn_daily_store_sales_repair_audit (
  brand_key,
  store_id,
  business_date,
  repair_key,
  previous_trans_count,
  previous_net_sales,
  previous_gross_sales,
  previous_tax,
  replacement_trans_count,
  replacement_net_sales,
  replacement_gross_sales,
  replacement_tax,
  source_reference,
  reason
)
SELECT
  final.brand_key,
  final.store_id,
  final.business_date,
  'manual_dunn_report_hudson_alignment_2026-08-12',
  final.trans_count,
  final.net_sales,
  final.gross_sales,
  final.tax,
  final.trans_count,
  overrides.net_sales,
  final.gross_sales,
  final.tax,
  'DBC - Daily Sales Report 08-09-2026.xlsx',
  'Align Hudson daily net sales to the manually distributed Dunn report. Traffic, gross sales, and tax remain unchanged.'
FROM dunn_hudson_sales_overrides overrides
JOIN public.stores stores
  ON stores.brand_key = 'dunn_brothers'
 AND stores.store_key ~ '^[0-9]+$'
 AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer = 52
JOIN public.dunn_daily_store_sales final
  ON final.brand_key = stores.brand_key
 AND final.store_id = stores.id
 AND final.business_date = overrides.business_date
ON CONFLICT (brand_key, store_id, business_date, repair_key) DO NOTHING;

INSERT INTO public.dunn_daily_store_sales_overrides (
  brand_key,
  store_id,
  business_date,
  net_sales,
  trans_count,
  source_reference,
  reason
)
SELECT
  stores.brand_key,
  stores.id,
  overrides.business_date,
  overrides.net_sales,
  NULL,
  'DBC - Daily Sales Report 08-09-2026.xlsx',
  'Sales-only alignment to the manually distributed Dunn report for Hudson; original Plum values remain in the source and repair audit tables.'
FROM dunn_hudson_sales_overrides overrides
JOIN public.stores stores
  ON stores.brand_key = 'dunn_brothers'
 AND stores.store_key ~ '^[0-9]+$'
 AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer = 52
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  net_sales = EXCLUDED.net_sales,
  trans_count = EXCLUDED.trans_count,
  source_reference = EXCLUDED.source_reference,
  reason = EXCLUDED.reason,
  active = true,
  updated_at = now();

UPDATE public.dunn_daily_store_sales final
SET
  net_sales = overrides.net_sales,
  net_sales_source = 'historical_override',
  source_refreshed_at = GREATEST(
    final.source_refreshed_at,
    overrides.updated_at
  ),
  materialized_at = now(),
  updated_at = now()
FROM public.dunn_daily_store_sales_overrides overrides
JOIN public.stores stores
  ON stores.brand_key = overrides.brand_key
 AND stores.id = overrides.store_id
 AND stores.store_key ~ '^[0-9]+$'
 AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer = 52
WHERE final.brand_key = overrides.brand_key
  AND final.store_id = overrides.store_id
  AND final.business_date = overrides.business_date
  AND overrides.active = true
  AND overrides.business_date IN (
    SELECT business_date FROM dunn_hudson_sales_overrides
  )
  AND (
    final.net_sales,
    final.net_sales_source
  ) IS DISTINCT FROM (
    overrides.net_sales,
    'historical_override'
  );

COMMIT;
