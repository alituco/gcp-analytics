BEGIN;

DO $$
DECLARE
  matched_stores integer;
BEGIN
  SELECT count(*)
  INTO matched_stores
  FROM public.stores stores
  WHERE stores.brand_key = 'dunn_brothers'
    AND stores.store_key ~ '^[0-9]+$'
    AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
      ANY (ARRAY[7, 219, 235]);

  IF matched_stores <> 3 THEN
    RAISE EXCEPTION
      'Expected all 3 Dunn stores for the QU comma-sales overrides, found %',
      matched_stores;
  END IF;
END
$$;

WITH overrides(
  store_id_num,
  business_date,
  net_sales,
  trans_count,
  check_id,
  omitted_check_sales
) AS (
  VALUES
    (
      7,
      DATE '2025-07-24',
      3419.04::numeric(18, 2),
      224,
      '250724121326286'::text,
      1031.00::numeric(18, 2)
    ),
    (
      219,
      DATE '2025-09-16',
      3308.62::numeric(18, 2),
      234,
      '250916231129849'::text,
      1089.90::numeric(18, 2)
    ),
    (
      235,
      DATE '2025-10-31',
      2880.85::numeric(18, 2),
      158,
      '251031203126422'::text,
      1244.00::numeric(18, 2)
    )
), resolved AS (
  SELECT
    stores.id AS store_id,
    overrides.business_date,
    overrides.net_sales,
    overrides.trans_count,
    overrides.check_id,
    overrides.omitted_check_sales
  FROM overrides
  JOIN public.stores stores
    ON stores.brand_key = 'dunn_brothers'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     overrides.store_id_num
)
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
  'dunn_brothers',
  resolved.store_id,
  resolved.business_date,
  resolved.net_sales,
  resolved.trans_count,
  'QU check-detail API and Silver raw_json forensic audit, verified 2026-09-16',
  format(
    'Legacy QU check %s retained %s in raw_json, but the comma-formatted sales value parsed as NULL and was omitted from the daily total.',
    resolved.check_id,
    to_char(resolved.omitted_check_sales, 'FM999999990.00')
  )
FROM resolved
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
  trans_count = overrides.trans_count,
  net_sales_source = 'historical_override',
  trans_count_source = 'historical_override',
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
WHERE overrides.brand_key = final.brand_key
  AND overrides.store_id = final.store_id
  AND overrides.business_date = final.business_date
  AND overrides.active = true
  AND (
    COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer,
    overrides.business_date
  ) IN (
    (7, DATE '2025-07-24'),
    (219, DATE '2025-09-16'),
    (235, DATE '2025-10-31')
  )
  AND (
    final.net_sales,
    final.trans_count,
    final.net_sales_source,
    final.trans_count_source
  ) IS DISTINCT FROM (
    overrides.net_sales,
    overrides.trans_count,
    'historical_override',
    'historical_override'
  );

COMMIT;
