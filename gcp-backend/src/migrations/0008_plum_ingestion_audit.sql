-- Migration 0008: Persist Altametrics raw responses and closed-store sales flags.

CREATE TABLE IF NOT EXISTS public.plum_ingestion_altametrics_responses (
  id bigserial PRIMARY KEY,
  run_id bigint REFERENCES public.plum_ingestion_runs(id) ON DELETE SET NULL,
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  business_date date NOT NULL,
  request_url text NOT NULL,
  http_status integer NOT NULL,
  response_body text NOT NULL,
  response_sha256 text NOT NULL,
  response_bytes integer NOT NULL,
  parsed_store_count integer NOT NULL DEFAULT 0,
  filtered_store_count integer NOT NULL DEFAULT 0,
  total_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plum_ingestion_altametrics_responses_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_ingestion_altametrics_responses_http_status_check
    CHECK (http_status >= 100 AND http_status <= 599),
  CONSTRAINT plum_ingestion_altametrics_responses_response_bytes_check
    CHECK (response_bytes >= 0),
  CONSTRAINT plum_ingestion_altametrics_responses_parsed_store_count_check
    CHECK (parsed_store_count >= 0),
  CONSTRAINT plum_ingestion_altametrics_responses_filtered_store_count_check
    CHECK (filtered_store_count >= 0)
);

CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_run_idx
  ON public.plum_ingestion_altametrics_responses (run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_brand_date_idx
  ON public.plum_ingestion_altametrics_responses (brand_key, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_sha_idx
  ON public.plum_ingestion_altametrics_responses (response_sha256);

CREATE TABLE IF NOT EXISTS public.plum_ingestion_sales_anomalies (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  run_id bigint REFERENCES public.plum_ingestion_runs(id) ON DELETE SET NULL,
  store_id bigint NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  store_key text NOT NULL,
  store_name text NOT NULL,
  business_date date NOT NULL,
  anomaly_type text NOT NULL DEFAULT 'closed_store_sales',
  source text NOT NULL,
  trans_count integer NOT NULL DEFAULT 0,
  net_sales numeric(14,2) NOT NULL DEFAULT 0,
  gross_sales numeric(14,2) NOT NULL DEFAULT 0,
  tax numeric(14,2) NOT NULL DEFAULT 0,
  no_data boolean NOT NULL DEFAULT false,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  detected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT plum_ingestion_sales_anomalies_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_ingestion_sales_anomalies_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
  CONSTRAINT plum_ingestion_sales_anomalies_type_check
    CHECK (anomaly_type = ANY (ARRAY['closed_store_sales'::text])),
  CONSTRAINT plum_ingestion_sales_anomalies_status_check
    CHECK (status = ANY (ARRAY['open'::text, 'reviewed'::text, 'resolved'::text, 'ignored'::text])),
  CONSTRAINT plum_ingestion_sales_anomalies_nonnegative_check
    CHECK (trans_count >= 0 AND net_sales >= 0 AND gross_sales >= 0 AND tax >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_uq
  ON public.plum_ingestion_sales_anomalies
    (brand_key, store_id, business_date, anomaly_type);

CREATE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_status_idx
  ON public.plum_ingestion_sales_anomalies
    (brand_key, status, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_run_idx
  ON public.plum_ingestion_sales_anomalies
    (run_id, business_date DESC);
