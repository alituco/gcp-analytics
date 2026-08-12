BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_daily_store_sales_overrides (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  net_sales numeric(18, 2),
  trans_count integer,
  source_reference text NOT NULL,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_store_sales_overrides_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_store_sales_overrides_values_check
    CHECK (net_sales IS NOT NULL OR trans_count IS NOT NULL),
  CONSTRAINT dunn_daily_store_sales_overrides_net_sales_check
    CHECK (net_sales IS NULL OR net_sales >= 0),
  CONSTRAINT dunn_daily_store_sales_overrides_trans_count_check
    CHECK (trans_count IS NULL OR trans_count >= 0),
  CONSTRAINT dunn_daily_store_sales_overrides_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_daily_store_sales_overrides_uq
    UNIQUE (brand_key, store_id, business_date)
);

CREATE INDEX IF NOT EXISTS dunn_daily_store_sales_overrides_date_idx
  ON public.dunn_daily_store_sales_overrides (business_date, store_id)
  WHERE active = true;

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
      ANY (ARRAY[7, 190, 232, 249]);

  IF matched_stores <> 4 THEN
    RAISE EXCEPTION
      'Expected all 4 Dunn stores for the historical override, found %',
      matched_stores;
  END IF;
END
$$;

ALTER TABLE public.dunn_daily_store_sales
  DROP CONSTRAINT IF EXISTS dunn_daily_store_sales_net_source_check;
ALTER TABLE public.dunn_daily_store_sales
  ADD CONSTRAINT dunn_daily_store_sales_net_source_check
  CHECK (
    net_sales_source = ANY (
      ARRAY[
        'plum_daily_scrape'::text,
        'altametrics_daily_scrape'::text,
        'legacy_checks'::text,
        'plum_checks'::text,
        'historical_override'::text
      ]
    )
  );

ALTER TABLE public.dunn_daily_store_sales
  DROP CONSTRAINT IF EXISTS dunn_daily_store_sales_trans_source_check;
ALTER TABLE public.dunn_daily_store_sales
  ADD CONSTRAINT dunn_daily_store_sales_trans_source_check
  CHECK (
    trans_count_source = ANY (
      ARRAY[
        'plum_daily_scrape'::text,
        'altametrics_daily_scrape'::text,
        'legacy_checks'::text,
        'plum_checks'::text,
        'historical_override'::text
      ]
    )
  );

WITH overrides(store_id_num, business_date, net_sales, trans_count) AS (
  VALUES
    (190, DATE '2026-03-15', 516.72::numeric(18, 2), 3),
    (232, DATE '2026-03-15', 65.29::numeric(18, 2), 2),
    (7, DATE '2026-03-15', 52.77::numeric(18, 2), 3),
    (249, DATE '2026-03-15', 13.68::numeric(18, 2), 1)
), resolved AS (
  SELECT
    stores.id AS store_id,
    overrides.business_date,
    overrides.net_sales,
    overrides.trans_count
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
  'DBC - Daily Sales Report 08-09-2026.xlsx',
  'Plum retained check counts but returned zero sales for these historical store-days; the audited workbook supplies daily net sales and traffic only.'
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
WHERE overrides.brand_key = final.brand_key
  AND overrides.store_id = final.store_id
  AND overrides.business_date = final.business_date
  AND overrides.active = true
  AND overrides.business_date = DATE '2026-03-15'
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
