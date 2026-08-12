BEGIN;

-- The original historical dashboard scrape persisted zeroes for these five
-- store-days. A fresh authenticated weekly-sales request returned complete
-- Plum totals that reconcile exactly to the source workbook.
CREATE TEMP TABLE dunn_plum_sales_repairs (
  store_id_num integer NOT NULL,
  business_date date NOT NULL,
  trans_count integer NOT NULL,
  net_sales numeric(18, 2) NOT NULL,
  gross_sales numeric(18, 2) NOT NULL,
  tax numeric(18, 2) NOT NULL,
  PRIMARY KEY (store_id_num, business_date)
) ON COMMIT DROP;

INSERT INTO dunn_plum_sales_repairs (
  store_id_num,
  business_date,
  trans_count,
  net_sales,
  gross_sales,
  tax
)
VALUES
  (236, DATE '2025-07-08', 437, 3968.73, 4619.97, 497.29),
  (236, DATE '2025-07-16', 497, 4534.52, 5214.11, 568.15),
  (252, DATE '2025-07-17', 121, 1034.09, 1191.82, 129.53),
  (236, DATE '2025-07-22', 472, 4465.74, 5079.47, 554.48),
  (236, DATE '2025-07-31', 477, 4904.27, 5573.60, 614.39);

DO $$
DECLARE
  matched_rows integer;
BEGIN
  SELECT count(*)
  INTO matched_rows
  FROM dunn_plum_sales_repairs repairs
  JOIN public.stores stores
    ON stores.brand_key = 'dunn_brothers'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     repairs.store_id_num
  JOIN public.plum_daily_store_sales source
    ON source.brand_key = stores.brand_key
   AND source.store_id = stores.id
   AND source.business_date = repairs.business_date;

  IF matched_rows <> 5 THEN
    RAISE EXCEPTION
      'Expected 5 existing Dunn Plum rows for repair, found %',
      matched_rows;
  END IF;
END
$$;

WITH resolved AS (
  SELECT
    stores.id AS store_id,
    repairs.business_date,
    repairs.trans_count,
    repairs.net_sales,
    repairs.gross_sales,
    repairs.tax
  FROM dunn_plum_sales_repairs repairs
  JOIN public.stores stores
    ON stores.brand_key = 'dunn_brothers'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     repairs.store_id_num
)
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
  source.brand_key,
  source.store_id,
  source.business_date,
  'plum_weekly_refetch_2026-08-12',
  source.trans_count,
  source.net_sales,
  source.gross_sales,
  source.tax,
  resolved.trans_count,
  resolved.net_sales,
  resolved.gross_sales,
  resolved.tax,
  'Plum EOSiteCSGroup_weeklyCashReportData',
  'Historical dashboard rows stored zero; authenticated weekly Plum refetch recovered complete totals.'
FROM resolved
JOIN public.plum_daily_store_sales source
  ON source.brand_key = 'dunn_brothers'
 AND source.store_id = resolved.store_id
 AND source.business_date = resolved.business_date
ON CONFLICT (brand_key, store_id, business_date, repair_key) DO NOTHING;

WITH resolved AS (
  SELECT
    stores.id AS store_id,
    repairs.business_date,
    repairs.trans_count,
    repairs.net_sales,
    repairs.gross_sales,
    repairs.tax
  FROM dunn_plum_sales_repairs repairs
  JOIN public.stores stores
    ON stores.brand_key = 'dunn_brothers'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     repairs.store_id_num
)
UPDATE public.plum_daily_store_sales source
SET
  trans_count = resolved.trans_count,
  net_sales = resolved.net_sales,
  gross_sales = resolved.gross_sales,
  tax = resolved.tax,
  scraped_at = now(),
  no_data = false,
  source = 'plum_pos',
  updated_at = now()
FROM resolved
WHERE source.brand_key = 'dunn_brothers'
  AND source.store_id = resolved.store_id
  AND source.business_date = resolved.business_date
  AND (
    source.trans_count,
    source.net_sales,
    source.gross_sales,
    source.tax,
    source.no_data,
    source.source
  ) IS DISTINCT FROM (
    resolved.trans_count,
    resolved.net_sales,
    resolved.gross_sales,
    resolved.tax,
    false,
    'plum_pos'
  );

COMMIT;
