BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_check_daily_store_sales (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  check_count integer NOT NULL,
  net_sales numeric(18, 2) NOT NULL,
  gross_sales numeric(18, 2) NOT NULL,
  tax numeric(18, 2) NOT NULL,
  source_system text NOT NULL,
  source_relation text NOT NULL DEFAULT 'gcp_bronze.dunn_checks_combined_latest',
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_check_daily_store_sales_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_check_daily_store_sales_check_count_check
    CHECK (check_count >= 0),
  CONSTRAINT dunn_check_daily_store_sales_net_sales_check
    CHECK (net_sales >= 0),
  CONSTRAINT dunn_check_daily_store_sales_gross_sales_check
    CHECK (gross_sales >= 0),
  CONSTRAINT dunn_check_daily_store_sales_tax_check
    CHECK (tax >= 0),
  CONSTRAINT dunn_check_daily_store_sales_source_system_check
    CHECK (source_system = ANY (ARRAY['legacy'::text, 'plum'::text])),
  CONSTRAINT dunn_check_daily_store_sales_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_check_daily_store_sales_uq
    UNIQUE (brand_key, store_id, business_date)
);

CREATE INDEX IF NOT EXISTS dunn_check_daily_store_sales_date_idx
  ON public.dunn_check_daily_store_sales (business_date, store_id);

CREATE INDEX IF NOT EXISTS dunn_check_daily_store_sales_source_idx
  ON public.dunn_check_daily_store_sales (source_system, business_date);

-- Preserve rows from the short-lived mixed-source implementation, if present.
INSERT INTO public.dunn_check_daily_store_sales (
  brand_key,
  store_id,
  business_date,
  check_count,
  net_sales,
  gross_sales,
  tax,
  source_system,
  refreshed_at
)
SELECT
  brand_key,
  store_id,
  business_date,
  trans_count,
  net_sales,
  gross_sales,
  tax,
  'legacy',
  scraped_at
FROM public.plum_daily_store_sales
WHERE brand_key = 'dunn_brothers'
  AND source = 'dunn_legacy_checks'
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  check_count = EXCLUDED.check_count,
  net_sales = EXCLUDED.net_sales,
  gross_sales = EXCLUDED.gross_sales,
  tax = EXCLUDED.tax,
  source_system = EXCLUDED.source_system,
  refreshed_at = EXCLUDED.refreshed_at,
  updated_at = now();

DELETE FROM public.plum_daily_store_sales
WHERE brand_key = 'dunn_brothers'
  AND source = 'dunn_legacy_checks';

ALTER TABLE public.plum_daily_store_sales
  DROP CONSTRAINT IF EXISTS plum_daily_store_sales_source_check;

ALTER TABLE public.plum_daily_store_sales
  ADD CONSTRAINT plum_daily_store_sales_source_check
  CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text]));

COMMIT;
