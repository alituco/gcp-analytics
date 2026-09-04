BEGIN;

-- Lets every dependent table prove that its brand and store belong together.
CREATE UNIQUE INDEX IF NOT EXISTS stores_brand_id_uq
  ON public.stores (brand_key, id);

CREATE TABLE IF NOT EXISTS public.dunn_historical_check_import_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers'
    REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL,
  source_kind text NOT NULL,
  source_object_key text NOT NULL,
  source_object_version text,
  source_object_sha256 text NOT NULL,
  source_schema_version integer NOT NULL DEFAULT 1,
  target_start_date date NOT NULL,
  target_end_date date NOT NULL,
  status text NOT NULL DEFAULT 'loading',
  manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_row_count integer NOT NULL DEFAULT 0,
  inserted_record_count integer NOT NULL DEFAULT 0,
  updated_record_count integer NOT NULL DEFAULT 0,
  quarantined_record_count integer NOT NULL DEFAULT 0,
  failed_record_count integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  source_extracted_at timestamptz,
  finished_at timestamptz,
  error_text text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_historical_check_import_runs_brand_id_uq
    UNIQUE (brand_key, id),
  CONSTRAINT dunn_historical_check_import_runs_source_uq
    UNIQUE (
      brand_key,
      source_system,
      source_kind,
      source_object_key,
      source_object_sha256
    ),
  CONSTRAINT dunn_historical_check_import_runs_brand_chk
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_historical_check_import_runs_source_system_chk
    CHECK (btrim(source_system) <> ''),
  CONSTRAINT dunn_historical_check_import_runs_source_kind_chk
    CHECK (source_kind IN ('checks', 'receipts')),
  CONSTRAINT dunn_historical_check_import_runs_source_key_chk
    CHECK (btrim(source_object_key) <> ''),
  CONSTRAINT dunn_historical_check_import_runs_source_sha_chk
    CHECK (source_object_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT dunn_historical_check_import_runs_schema_version_chk
    CHECK (source_schema_version >= 1),
  CONSTRAINT dunn_historical_check_import_runs_date_order_chk
    CHECK (target_start_date <= target_end_date),
  CONSTRAINT dunn_historical_check_import_runs_status_chk
    CHECK (status IN ('loading', 'completed', 'failed')),
  CONSTRAINT dunn_historical_check_import_runs_manifest_object_chk
    CHECK (jsonb_typeof(manifest) = 'object'),
  CONSTRAINT dunn_historical_check_import_runs_counts_chk
    CHECK (
      source_row_count >= 0
      AND inserted_record_count >= 0
      AND updated_record_count >= 0
      AND quarantined_record_count >= 0
      AND failed_record_count >= 0
    ),
  CONSTRAINT dunn_historical_check_import_runs_finished_chk
    CHECK (
      (status = 'loading' AND finished_at IS NULL)
      OR (status IN ('completed', 'failed') AND finished_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS dunn_historical_check_import_runs_created_idx
  ON public.dunn_historical_check_import_runs
  (brand_key, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.dunn_historical_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers'
    REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL,
  source_store_id text NOT NULL,
  source_check_id text NOT NULL,
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  reference_number text,
  check_number text,
  status text,
  check_ts timestamp without time zone,
  terminal_name text,
  order_type_name text,
  order_channel_name text,
  items_sold_count integer,
  gross_sales_cents bigint,
  discounts_cents bigint,
  net_sales_cents bigint,
  taxes_cents bigint,
  service_charges_cents bigint,
  tips_cents bigint,
  amount_due_cents bigint,
  amount_paid_cents bigint,
  currency_code text NOT NULL DEFAULT 'USD',
  source_record_sha256 text NOT NULL,
  first_import_run_id bigint NOT NULL,
  last_import_run_id bigint NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_historical_checks_brand_store_id_uq
    UNIQUE (brand_key, store_id, id),
  CONSTRAINT dunn_historical_checks_source_identity_uq
    UNIQUE (
      brand_key,
      source_system,
      source_store_id,
      business_date,
      source_check_id
    ),
  CONSTRAINT dunn_historical_checks_brand_chk
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_historical_checks_source_system_chk
    CHECK (btrim(source_system) <> ''),
  CONSTRAINT dunn_historical_checks_source_store_chk
    CHECK (btrim(source_store_id) <> ''),
  CONSTRAINT dunn_historical_checks_source_check_chk
    CHECK (btrim(source_check_id) <> ''),
  CONSTRAINT dunn_historical_checks_store_brand_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_historical_checks_first_run_fkey
    FOREIGN KEY (brand_key, first_import_run_id)
    REFERENCES public.dunn_historical_check_import_runs (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_historical_checks_last_run_fkey
    FOREIGN KEY (brand_key, last_import_run_id)
    REFERENCES public.dunn_historical_check_import_runs (brand_key, id)
    ON DELETE RESTRICT,
  -- Refund checks legitimately carry a negative items_sold_count and money.
  CONSTRAINT dunn_historical_checks_currency_chk
    CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT dunn_historical_checks_source_sha_chk
    CHECK (source_record_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT dunn_historical_checks_seen_order_chk
    CHECK (first_seen_at <= last_seen_at)
);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_list_idx
  ON public.dunn_historical_checks
  (brand_key, business_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_store_list_idx
  ON public.dunn_historical_checks
  (brand_key, store_id, business_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_source_check_idx
  ON public.dunn_historical_checks
  (brand_key, source_check_id, business_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_reference_number_idx
  ON public.dunn_historical_checks
  (brand_key, reference_number, business_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_check_number_idx
  ON public.dunn_historical_checks
  (brand_key, check_number, business_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS dunn_historical_checks_status_list_idx
  ON public.dunn_historical_checks
  (brand_key, status, business_date DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.dunn_historical_check_receipts (
  historical_check_id bigint PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  receipt_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_schema_version integer NOT NULL DEFAULT 1,
  receipt_text text,
  text_sanitizer_version text,
  source_payload_sha256 text NOT NULL,
  first_import_run_id bigint NOT NULL,
  last_import_run_id bigint NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_historical_check_receipts_scope_fkey
    FOREIGN KEY (brand_key, store_id, historical_check_id)
    REFERENCES public.dunn_historical_checks (brand_key, store_id, id)
    ON DELETE CASCADE,
  CONSTRAINT dunn_historical_check_receipts_brand_chk
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_historical_check_receipts_payload_object_chk
    CHECK (jsonb_typeof(receipt_payload) = 'object'),
  CONSTRAINT dunn_historical_check_receipts_payload_size_chk
    CHECK (octet_length(receipt_payload::text) <= 2097152),
  CONSTRAINT dunn_historical_check_receipts_schema_version_chk
    CHECK (payload_schema_version >= 1),
  CONSTRAINT dunn_historical_check_receipts_text_sanitizer_chk
    CHECK (
      (receipt_text IS NULL AND text_sanitizer_version IS NULL)
      OR (
        receipt_text IS NOT NULL
        AND btrim(receipt_text) <> ''
        AND octet_length(receipt_text) <= 2097152
        AND text_sanitizer_version IS NOT NULL
        AND btrim(text_sanitizer_version) <> ''
      )
    ),
  CONSTRAINT dunn_historical_check_receipts_source_sha_chk
    CHECK (source_payload_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT dunn_historical_check_receipts_first_run_fkey
    FOREIGN KEY (brand_key, first_import_run_id)
    REFERENCES public.dunn_historical_check_import_runs (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_historical_check_receipts_last_run_fkey
    FOREIGN KEY (brand_key, last_import_run_id)
    REFERENCES public.dunn_historical_check_import_runs (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_historical_check_receipts_seen_order_chk
    CHECK (first_seen_at <= last_seen_at)
);

COMMENT ON TABLE public.dunn_historical_check_import_runs IS
  'Source-file lineage and outcomes for Dunn historical check imports.';

COMMENT ON TABLE public.dunn_historical_checks IS
  'Postgres serving headers for source-faithful, store-authorized Dunn historical check search.';

COMMENT ON COLUMN public.dunn_historical_checks.source_check_id IS
  'Canonical source identity from checknumbersubreport.checkid; never substitute the non-unique ReferenceNumber.';

COMMENT ON COLUMN public.dunn_historical_checks.check_number IS
  'Display/search value from source checkNumber; not the canonical source identity.';

COMMENT ON COLUMN public.dunn_historical_checks.reference_number IS
  'Display/search value from source referenceNumber; not a unique identity.';

COMMENT ON COLUMN public.dunn_historical_checks.check_ts IS
  'The sole source-local wall timestamp supplied by QU; no timezone and not inferred as an open or close time.';

COMMENT ON COLUMN public.dunn_historical_checks.gross_sales_cents IS
  'Signed source gross_sales stored as lossless integer cents; refund values may be negative.';

COMMENT ON TABLE public.dunn_historical_check_receipts IS
  'Canonical item JSON plus safe decoded fixed-width receipt text; the source is not HTML.';

COMMENT ON COLUMN public.dunn_historical_check_receipts.receipt_text IS
  'URL-decoded receipt text after versioned PII/payment redaction and control-character sanitization.';

COMMIT;
