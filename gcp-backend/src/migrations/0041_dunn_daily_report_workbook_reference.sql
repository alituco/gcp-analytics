BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_daily_report_reference_batches (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers'
    REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  report_as_of date NOT NULL,
  comparison_start_date date NOT NULL,
  comparison_through_date date NOT NULL,
  source_filename text NOT NULL,
  source_sha256 text NOT NULL,
  source_sheet text NOT NULL DEFAULT 'Daily Sales Source Data',
  load_scope text NOT NULL DEFAULT 'full_snapshot',
  status text NOT NULL DEFAULT 'pending',
  manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_row_count integer NOT NULL DEFAULT 0,
  mapped_row_count integer NOT NULL DEFAULT 0,
  unmapped_row_count integer NOT NULL DEFAULT 0,
  imported_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_report_reference_batches_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_report_reference_batches_comparison_check
    CHECK (
      comparison_start_date <= comparison_through_date
      AND comparison_through_date < report_as_of
      AND comparison_through_date = report_as_of - 364
    ),
  CONSTRAINT dunn_daily_report_reference_batches_hash_check
    CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT dunn_daily_report_reference_batches_scope_check
    CHECK (load_scope IN ('full_snapshot', 'reconciliation_delta')),
  CONSTRAINT dunn_daily_report_reference_batches_status_check
    CHECK (status IN ('pending', 'active', 'superseded', 'failed')),
  CONSTRAINT dunn_daily_report_reference_batches_manifest_check
    CHECK (jsonb_typeof(manifest) = 'object'),
  CONSTRAINT dunn_daily_report_reference_batches_counts_check
    CHECK (
      source_row_count >= 0
      AND mapped_row_count >= 0
      AND unmapped_row_count >= 0
      AND mapped_row_count + unmapped_row_count = source_row_count
    ),
  CONSTRAINT dunn_daily_report_reference_batches_source_uq
    UNIQUE (brand_key, source_sha256),
  CONSTRAINT dunn_daily_report_reference_batches_brand_id_uq
    UNIQUE (brand_key, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS dunn_daily_report_reference_batches_active_uq
  ON public.dunn_daily_report_reference_batches (brand_key)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.dunn_daily_report_reference_rows (
  id bigserial PRIMARY KEY,
  batch_id bigint NOT NULL,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  source_row_number integer NOT NULL,
  source_location text NOT NULL,
  source_location_key text NOT NULL,
  store_id bigint,
  mapping_status text NOT NULL,
  business_date date NOT NULL,
  net_sales numeric(18, 2) NOT NULL,
  trans_count integer NOT NULL,
  is_comp boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_report_reference_rows_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_report_reference_rows_row_check
    CHECK (source_row_number > 1),
  CONSTRAINT dunn_daily_report_reference_rows_location_check
    CHECK (
      length(btrim(source_location)) > 0
      AND length(btrim(source_location_key)) > 0
    ),
  CONSTRAINT dunn_daily_report_reference_rows_mapping_check
    CHECK (
      (mapping_status = 'mapped' AND store_id IS NOT NULL)
      OR (mapping_status = 'unmapped' AND store_id IS NULL)
    ),
  CONSTRAINT dunn_daily_report_reference_rows_values_check
    CHECK (net_sales >= 0 AND trans_count >= 0),
  CONSTRAINT dunn_daily_report_reference_rows_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_daily_report_reference_rows_batch_fkey
    FOREIGN KEY (brand_key, batch_id)
    REFERENCES public.dunn_daily_report_reference_batches (brand_key, id)
    ON DELETE CASCADE,
  CONSTRAINT dunn_daily_report_reference_rows_source_uq
    UNIQUE (batch_id, source_row_number)
);

CREATE INDEX IF NOT EXISTS dunn_daily_report_reference_rows_store_date_idx
  ON public.dunn_daily_report_reference_rows (brand_key, store_id, business_date)
  WHERE store_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS dunn_daily_report_reference_rows_unmapped_date_idx
  ON public.dunn_daily_report_reference_rows (brand_key, business_date)
  WHERE store_id IS NULL;

CREATE OR REPLACE VIEW public.dunn_daily_report_workbook_effective AS
SELECT
  rows.brand_key,
  rows.store_id,
  rows.business_date,
  sum(rows.net_sales)::numeric(18, 2) AS net_sales,
  sum(rows.trans_count)::integer AS trans_count,
  bool_or(rows.is_comp) AS is_comp,
  min(rows.source_location) AS source_location,
  min(rows.source_location_key) AS source_location_key,
  batches.id AS source_batch_id,
  batches.report_as_of,
  batches.comparison_start_date,
  batches.comparison_through_date,
  batches.source_filename,
  batches.source_sha256,
  batches.imported_at AS reference_updated_at
FROM public.dunn_daily_report_reference_rows rows
JOIN public.dunn_daily_report_reference_batches batches
  ON batches.id = rows.batch_id
 AND batches.brand_key = rows.brand_key
 AND batches.status = 'active'
WHERE rows.store_id IS NOT NULL
  AND rows.business_date <= batches.comparison_through_date
  AND rows.business_date >= batches.comparison_start_date
GROUP BY
  rows.brand_key,
  rows.store_id,
  rows.business_date,
  batches.id,
  batches.report_as_of,
  batches.comparison_start_date,
  batches.comparison_through_date,
  batches.source_filename,
  batches.source_sha256,
  batches.imported_at;

ALTER TABLE public.dunn_daily_store_sales
  ADD COLUMN IF NOT EXISTS reference_batch_id bigint;

ALTER TABLE public.dunn_daily_store_sales
  DROP CONSTRAINT IF EXISTS dunn_daily_store_sales_reference_batch_fkey;
ALTER TABLE public.dunn_daily_store_sales
  ADD CONSTRAINT dunn_daily_store_sales_reference_batch_fkey
  FOREIGN KEY (reference_batch_id)
  REFERENCES public.dunn_daily_report_reference_batches(id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS dunn_daily_store_sales_reference_batch_idx
  ON public.dunn_daily_store_sales (reference_batch_id)
  WHERE reference_batch_id IS NOT NULL;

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
        'historical_override'::text,
        'workbook_reference'::text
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
        'historical_override'::text,
        'workbook_reference'::text
      ]
    )
  );

COMMIT;
