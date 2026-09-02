BEGIN;

CREATE TABLE IF NOT EXISTS public.rusty_daily_store_sales_overrides (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'rusty_taco',
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  net_sales numeric(18, 2),
  trans_count integer,
  correction_batch_key text NOT NULL,
  source_reference text NOT NULL,
  source_sha256 text NOT NULL,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rusty_daily_store_sales_overrides_brand_check
    CHECK (brand_key = 'rusty_taco'),
  CONSTRAINT rusty_daily_store_sales_overrides_values_check
    CHECK (net_sales IS NOT NULL OR trans_count IS NOT NULL),
  CONSTRAINT rusty_daily_store_sales_overrides_net_sales_check
    CHECK (net_sales IS NULL OR net_sales >= 0),
  CONSTRAINT rusty_daily_store_sales_overrides_trans_count_check
    CHECK (trans_count IS NULL OR trans_count >= 0),
  CONSTRAINT rusty_daily_store_sales_overrides_sha256_check
    CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT rusty_daily_store_sales_overrides_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT rusty_daily_store_sales_overrides_uq
    UNIQUE (brand_key, store_id, business_date)
);

CREATE INDEX IF NOT EXISTS rusty_daily_store_sales_overrides_date_idx
  ON public.rusty_daily_store_sales_overrides (business_date, store_id)
  WHERE active = true;

DO $$
DECLARE
  matched_stores integer;
BEGIN
  SELECT count(*)
  INTO matched_stores
  FROM public.stores stores
  WHERE stores.brand_key = 'rusty_taco'
    AND stores.store_key ~ '^[0-9]+$'
    AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
      ANY (ARRAY[3769, 3848, 3971]);

  IF matched_stores <> 3 THEN
    RAISE EXCEPTION
      'Expected all 3 Rusty Taco stores for the historical overrides, found %',
      matched_stores;
  END IF;
END
$$;

WITH source_values(store_number, business_date, net_sales, trans_count) AS (
  VALUES
    (3848, DATE '2025-01-01', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-01-02', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-01-03', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-01-04', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-01-05', NULL::numeric(18, 2), 41),
    (3848, DATE '2025-01-06', NULL::numeric(18, 2), 28),
    (3848, DATE '2025-01-07', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-01-08', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-01-09', NULL::numeric(18, 2), 53),
    (3848, DATE '2025-01-10', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-01-11', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-01-12', NULL::numeric(18, 2), 55),
    (3848, DATE '2025-01-13', NULL::numeric(18, 2), 54),
    (3848, DATE '2025-01-14', NULL::numeric(18, 2), 55),
    (3848, DATE '2025-01-15', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-01-16', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-01-17', NULL::numeric(18, 2), 78),
    (3848, DATE '2025-01-18', NULL::numeric(18, 2), 77),
    (3848, DATE '2025-01-19', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-01-20', NULL::numeric(18, 2), 42),
    (3848, DATE '2025-01-22', NULL::numeric(18, 2), 37),
    (3848, DATE '2025-01-23', NULL::numeric(18, 2), 60),
    (3848, DATE '2025-01-24', NULL::numeric(18, 2), 87),
    (3848, DATE '2025-01-25', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-01-26', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-01-27', NULL::numeric(18, 2), 42),
    (3848, DATE '2025-01-28', NULL::numeric(18, 2), 66),
    (3848, DATE '2025-01-29', NULL::numeric(18, 2), 87),
    (3848, DATE '2025-01-30', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-01-31', NULL::numeric(18, 2), 114),
    (3848, DATE '2025-02-01', NULL::numeric(18, 2), 87),
    (3848, DATE '2025-02-02', NULL::numeric(18, 2), 60),
    (3848, DATE '2025-02-03', NULL::numeric(18, 2), 57),
    (3848, DATE '2025-02-04', NULL::numeric(18, 2), 49),
    (3848, DATE '2025-02-05', NULL::numeric(18, 2), 88),
    (3848, DATE '2025-02-06', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-02-07', NULL::numeric(18, 2), 88),
    (3848, DATE '2025-02-08', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-02-09', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-02-10', NULL::numeric(18, 2), 39),
    (3848, DATE '2025-02-11', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-02-12', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-02-13', NULL::numeric(18, 2), 80),
    (3848, DATE '2025-02-14', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-02-15', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-02-16', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-02-17', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-02-18', NULL::numeric(18, 2), 47),
    (3848, DATE '2025-02-19', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-02-20', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-02-21', NULL::numeric(18, 2), 65),
    (3848, DATE '2025-02-22', NULL::numeric(18, 2), 88),
    (3848, DATE '2025-02-23', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-02-24', NULL::numeric(18, 2), 53),
    (3848, DATE '2025-02-25', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-02-26', NULL::numeric(18, 2), 80),
    (3848, DATE '2025-02-27', NULL::numeric(18, 2), 110),
    (3848, DATE '2025-02-28', NULL::numeric(18, 2), 78),
    (3848, DATE '2025-03-01', NULL::numeric(18, 2), 87),
    (3848, DATE '2025-03-02', NULL::numeric(18, 2), 80),
    (3848, DATE '2025-03-03', NULL::numeric(18, 2), 60),
    (3848, DATE '2025-03-04', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-03-05', NULL::numeric(18, 2), 93),
    (3848, DATE '2025-03-06', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-03-07', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-03-08', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-03-09', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-03-10', NULL::numeric(18, 2), 42),
    (3848, DATE '2025-03-11', NULL::numeric(18, 2), 59),
    (3848, DATE '2025-03-12', NULL::numeric(18, 2), 83),
    (3848, DATE '2025-03-13', NULL::numeric(18, 2), 67),
    (3848, DATE '2025-03-14', NULL::numeric(18, 2), 94),
    (3848, DATE '2025-03-15', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-03-16', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-03-17', NULL::numeric(18, 2), 73),
    (3848, DATE '2025-03-18', NULL::numeric(18, 2), 67),
    (3848, DATE '2025-03-19', NULL::numeric(18, 2), 95),
    (3848, DATE '2025-03-20', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-03-21', NULL::numeric(18, 2), 81),
    (3848, DATE '2025-03-22', NULL::numeric(18, 2), 64),
    (3848, DATE '2025-03-23', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-03-24', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-03-25', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-03-26', NULL::numeric(18, 2), 88),
    (3848, DATE '2025-03-27', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-03-28', NULL::numeric(18, 2), 97),
    (3848, DATE '2025-03-29', NULL::numeric(18, 2), 55),
    (3848, DATE '2025-03-30', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-03-31', NULL::numeric(18, 2), 53),
    (3848, DATE '2025-04-01', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-04-02', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-04-03', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-04-04', NULL::numeric(18, 2), 66),
    (3848, DATE '2025-04-05', NULL::numeric(18, 2), 50),
    (3848, DATE '2025-04-06', NULL::numeric(18, 2), 67),
    (3848, DATE '2025-04-07', NULL::numeric(18, 2), 40),
    (3848, DATE '2025-04-08', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-04-09', NULL::numeric(18, 2), 97),
    (3848, DATE '2025-04-10', NULL::numeric(18, 2), 104),
    (3848, DATE '2025-04-11', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-04-12', NULL::numeric(18, 2), 86),
    (3848, DATE '2025-04-13', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-04-14', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-04-15', NULL::numeric(18, 2), 79),
    (3848, DATE '2025-04-16', NULL::numeric(18, 2), 86),
    (3848, DATE '2025-04-17', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-04-18', NULL::numeric(18, 2), 115),
    (3848, DATE '2025-04-19', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-04-20', NULL::numeric(18, 2), 47),
    (3848, DATE '2025-04-21', NULL::numeric(18, 2), 65),
    (3848, DATE '2025-04-22', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-04-23', NULL::numeric(18, 2), 67),
    (3848, DATE '2025-04-24', NULL::numeric(18, 2), 57),
    (3848, DATE '2025-04-25', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-04-26', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-04-27', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-04-28', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-04-29', NULL::numeric(18, 2), 85),
    (3848, DATE '2025-04-30', NULL::numeric(18, 2), 93),
    (3848, DATE '2025-05-01', NULL::numeric(18, 2), 91),
    (3848, DATE '2025-05-02', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-05-03', NULL::numeric(18, 2), 96),
    (3848, DATE '2025-05-04', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-05-05', NULL::numeric(18, 2), 136),
    (3848, DATE '2025-05-06', NULL::numeric(18, 2), 59),
    (3848, DATE '2025-05-07', NULL::numeric(18, 2), 79),
    (3848, DATE '2025-05-08', NULL::numeric(18, 2), 102),
    (3848, DATE '2025-05-09', NULL::numeric(18, 2), 100),
    (3848, DATE '2025-05-10', NULL::numeric(18, 2), 83),
    (3848, DATE '2025-05-11', NULL::numeric(18, 2), 57),
    (3848, DATE '2025-05-12', NULL::numeric(18, 2), 84),
    (3848, DATE '2025-05-13', NULL::numeric(18, 2), 82),
    (3848, DATE '2025-05-14', NULL::numeric(18, 2), 93),
    (3848, DATE '2025-05-15', NULL::numeric(18, 2), 64),
    (3848, DATE '2025-05-16', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-05-17', NULL::numeric(18, 2), 54),
    (3848, DATE '2025-05-18', NULL::numeric(18, 2), 77),
    (3848, DATE '2025-05-19', NULL::numeric(18, 2), 58),
    (3848, DATE '2025-05-20', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-05-21', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-05-22', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-05-23', NULL::numeric(18, 2), 76),
    (3848, DATE '2025-05-24', NULL::numeric(18, 2), 60),
    (3848, DATE '2025-05-25', NULL::numeric(18, 2), 64),
    (3848, DATE '2025-05-26', NULL::numeric(18, 2), 49),
    (3848, DATE '2025-05-27', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-05-28', NULL::numeric(18, 2), 84),
    (3848, DATE '2025-05-29', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-05-30', NULL::numeric(18, 2), 72),
    (3848, DATE '2025-05-31', NULL::numeric(18, 2), 64),
    (3848, DATE '2025-06-01', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-06-02', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-06-03', NULL::numeric(18, 2), 66),
    (3848, DATE '2025-06-04', NULL::numeric(18, 2), 80),
    (3848, DATE '2025-06-05', NULL::numeric(18, 2), 73),
    (3848, DATE '2025-06-06', NULL::numeric(18, 2), 82),
    (3848, DATE '2025-06-07', NULL::numeric(18, 2), 69),
    (3848, DATE '2025-06-08', NULL::numeric(18, 2), 59),
    (3848, DATE '2025-06-09', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-06-10', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-06-11', NULL::numeric(18, 2), 75),
    (3848, DATE '2025-06-12', NULL::numeric(18, 2), 48),
    (3848, DATE '2025-06-13', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-06-14', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-06-15', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-06-16', NULL::numeric(18, 2), 46),
    (3848, DATE '2025-06-17', NULL::numeric(18, 2), 49),
    (3848, DATE '2025-06-18', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-06-19', NULL::numeric(18, 2), 82),
    (3848, DATE '2025-06-20', NULL::numeric(18, 2), 70),
    (3848, DATE '2025-06-21', NULL::numeric(18, 2), 80),
    (3848, DATE '2025-06-22', NULL::numeric(18, 2), 68),
    (3848, DATE '2025-06-23', NULL::numeric(18, 2), 57),
    (3848, DATE '2025-06-24', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-06-25', NULL::numeric(18, 2), 77),
    (3848, DATE '2025-06-26', NULL::numeric(18, 2), 92),
    (3848, DATE '2025-06-27', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-06-28', NULL::numeric(18, 2), 82),
    (3848, DATE '2025-06-29', NULL::numeric(18, 2), 60),
    (3848, DATE '2025-06-30', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-07-01', NULL::numeric(18, 2), 56),
    (3848, DATE '2025-07-02', NULL::numeric(18, 2), 108),
    (3848, DATE '2025-07-03', NULL::numeric(18, 2), 83),
    (3848, DATE '2025-07-04', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-07-05', NULL::numeric(18, 2), 62),
    (3848, DATE '2025-07-06', NULL::numeric(18, 2), 53),
    (3848, DATE '2025-07-07', NULL::numeric(18, 2), 47),
    (3848, DATE '2025-07-08', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-07-09', NULL::numeric(18, 2), 102),
    (3848, DATE '2025-07-10', NULL::numeric(18, 2), 61),
    (3848, DATE '2025-07-11', NULL::numeric(18, 2), 71),
    (3848, DATE '2025-07-12', NULL::numeric(18, 2), 74),
    (3848, DATE '2025-07-13', NULL::numeric(18, 2), 57),
    (3848, DATE '2025-07-14', NULL::numeric(18, 2), 51),
    (3848, DATE '2025-07-15', NULL::numeric(18, 2), 50),
    (3848, DATE '2025-07-16', NULL::numeric(18, 2), 91),
    (3848, DATE '2025-07-17', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-07-18', NULL::numeric(18, 2), 79),
    (3848, DATE '2025-07-19', NULL::numeric(18, 2), 73),
    (3848, DATE '2025-07-20', NULL::numeric(18, 2), 54),
    (3848, DATE '2025-07-21', NULL::numeric(18, 2), 52),
    (3848, DATE '2025-07-22', NULL::numeric(18, 2), 63),
    (3848, DATE '2025-07-23', NULL::numeric(18, 2), 86),
    (3848, DATE '2025-07-24', NULL::numeric(18, 2), 55),
    (3848, DATE '2025-07-25', NULL::numeric(18, 2), 110),
    (3848, DATE '2025-07-26', NULL::numeric(18, 2), 58),
    (3848, DATE '2025-07-27', NULL::numeric(18, 2), 73)
), resolved AS (
  SELECT
    stores.id AS store_id,
    source_values.business_date,
    source_values.net_sales,
    source_values.trans_count
  FROM source_values
  JOIN public.stores stores
    ON stores.brand_key = 'rusty_taco'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     source_values.store_number
)
INSERT INTO public.rusty_daily_store_sales_overrides (
  brand_key,
  store_id,
  business_date,
  net_sales,
  trans_count,
  correction_batch_key,
  source_reference,
  source_sha256,
  reason
)
SELECT
  'rusty_taco',
  resolved.store_id,
  resolved.business_date,
  resolved.net_sales,
  resolved.trans_count,
  'confiance_beaumont_traffic_2025',
  'Daily Sales Report - Rusty Taco 06-28-2026 Confiance Final(1).csv',
  'b2f3ed9575b30dfdc8196f9c3a22ec662534e41847ea4cbe471e59757cfd4e43',
  'Audited legacy Confiance report supplies exact Beaumont transaction counts where the serving fallback was previously used.'
FROM resolved
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  net_sales = EXCLUDED.net_sales,
  trans_count = EXCLUDED.trans_count,
  correction_batch_key = EXCLUDED.correction_batch_key,
  source_reference = EXCLUDED.source_reference,
  source_sha256 = EXCLUDED.source_sha256,
  reason = EXCLUDED.reason,
  active = true,
  updated_at = now();

WITH source_values(store_number, business_date, net_sales, trans_count) AS (
  VALUES
    (3769, DATE '2025-04-29', 2705.17::numeric(18, 2), NULL::integer),
    (3971, DATE '2025-04-12', 1008.30::numeric(18, 2), 57),
    (3971, DATE '2025-07-02', 1072.96::numeric(18, 2), 64),
    (3848, DATE '2025-07-28', 97.70::numeric(18, 2), 9)
), resolved AS (
  SELECT
    stores.id AS store_id,
    source_values.business_date,
    source_values.net_sales,
    source_values.trans_count
  FROM source_values
  JOIN public.stores stores
    ON stores.brand_key = 'rusty_taco'
   AND stores.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer =
     source_values.store_number
)
INSERT INTO public.rusty_daily_store_sales_overrides (
  brand_key,
  store_id,
  business_date,
  net_sales,
  trans_count,
  correction_batch_key,
  source_reference,
  source_sha256,
  reason
)
SELECT
  'rusty_taco',
  resolved.store_id,
  resolved.business_date,
  resolved.net_sales,
  resolved.trans_count,
  'confiance_missing_store_days_2025',
  'Daily Sales Report - Rusty Taco 06-28-2026 Confiance Final(1).csv',
  'b2f3ed9575b30dfdc8196f9c3a22ec662534e41847ea4cbe471e59757cfd4e43',
  'Audited legacy Confiance report repairs four confirmed Rusty Taco store-day metrics that were missing from canonical reporting.'
FROM resolved
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  net_sales = EXCLUDED.net_sales,
  trans_count = EXCLUDED.trans_count,
  correction_batch_key = EXCLUDED.correction_batch_key,
  source_reference = EXCLUDED.source_reference,
  source_sha256 = EXCLUDED.source_sha256,
  reason = EXCLUDED.reason,
  active = true,
  updated_at = now();

DO $$
DECLARE
  override_count integer;
  net_sales_count integer;
  trans_count_count integer;
  net_sales_total numeric(18, 2);
  beaumont_count integer;
  beaumont_traffic_total bigint;
  canonical_count integer;
  plum_count integer;
  complete_count integer;
BEGIN
  SELECT
    count(*),
    count(*) FILTER (WHERE net_sales IS NOT NULL),
    count(*) FILTER (WHERE trans_count IS NOT NULL),
    COALESCE(sum(net_sales), 0)
  INTO
    override_count,
    net_sales_count,
    trans_count_count,
    net_sales_total
  FROM public.rusty_daily_store_sales_overrides
  WHERE active = true
    AND correction_batch_key = ANY (
      ARRAY[
        'confiance_beaumont_traffic_2025',
        'confiance_missing_store_days_2025'
      ]
    );

  SELECT count(*), COALESCE(sum(overrides.trans_count), 0)
  INTO beaumont_count, beaumont_traffic_total
  FROM public.rusty_daily_store_sales_overrides overrides
  JOIN public.stores stores
    ON stores.brand_key = overrides.brand_key
   AND stores.id = overrides.store_id
  WHERE overrides.active = true
    AND overrides.correction_batch_key = 'confiance_beaumont_traffic_2025'
    AND stores.store_key ~ '^[0-9]+$'
    AND COALESCE(NULLIF(ltrim(stores.store_key, '0'), ''), '0')::integer = 3848;

  SELECT
    count(canonical.id),
    count(*) FILTER (WHERE canonical.source_system = 'plum_pos'),
    count(*) FILTER (WHERE canonical.no_data = false)
  INTO canonical_count, plum_count, complete_count
  FROM public.rusty_daily_store_sales_overrides overrides
  LEFT JOIN public.pos_daily_store_sales_canonical canonical
    ON canonical.brand_key = overrides.brand_key
   AND canonical.store_id = overrides.store_id
   AND canonical.business_date = overrides.business_date
  WHERE overrides.active = true
    AND overrides.correction_batch_key = ANY (
      ARRAY[
        'confiance_beaumont_traffic_2025',
        'confiance_missing_store_days_2025'
      ]
    );

  IF override_count <> 211
    OR net_sales_count <> 4
    OR trans_count_count <> 210
    OR net_sales_total <> 4884.13
    OR beaumont_count <> 207
    OR beaumont_traffic_total <> 14496
    OR canonical_count <> 211
    OR plum_count <> 211
    OR complete_count <> 211
  THEN
    RAISE EXCEPTION
      'Rusty Taco override seed validation failed: rows %, sales rows %, traffic rows %, sales total %, Beaumont rows %, Beaumont traffic %, canonical rows %, Plum rows %, complete rows %',
      override_count,
      net_sales_count,
      trans_count_count,
      net_sales_total,
      beaumont_count,
      beaumont_traffic_total,
      canonical_count,
      plum_count,
      complete_count;
  END IF;
END
$$;

COMMIT;
