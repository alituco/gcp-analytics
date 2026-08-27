BEGIN;

CREATE TABLE IF NOT EXISTS public.pos_store_source_periods (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  source_system text NOT NULL,
  effective_start_date date NOT NULL,
  effective_end_date date,
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id bigint,
  updated_by_user_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pos_store_source_periods_source_check
    CHECK (source_system = ANY (ARRAY['plum_pos'::text, 'toast_pos'::text])),
  CONSTRAINT pos_store_source_periods_date_check
    CHECK (
      effective_end_date IS NULL
      OR effective_end_date >= effective_start_date
    ),
  CONSTRAINT pos_store_source_periods_created_by_fkey
    FOREIGN KEY (created_by_user_id)
    REFERENCES public.users (id)
    ON DELETE SET NULL,
  CONSTRAINT pos_store_source_periods_updated_by_fkey
    FOREIGN KEY (updated_by_user_id)
    REFERENCES public.users (id)
    ON DELETE SET NULL,
  CONSTRAINT pos_store_source_periods_unique_start
    UNIQUE (brand_key, store_id, effective_start_date)
);

CREATE INDEX IF NOT EXISTS pos_store_source_periods_lookup_idx
  ON public.pos_store_source_periods (
    brand_key,
    store_id,
    effective_start_date,
    effective_end_date
  )
  WHERE enabled = true;

CREATE OR REPLACE FUNCTION public.reject_overlapping_pos_source_periods()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT NEW.enabled THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext(NEW.brand_key),
    (NEW.store_id % 2147483647)::integer
  );

  IF EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods existing
    WHERE existing.brand_key = NEW.brand_key
      AND existing.store_id = NEW.store_id
      AND existing.enabled = true
      AND existing.id <> COALESCE(NEW.id, 0)
      AND daterange(
        existing.effective_start_date,
        COALESCE(existing.effective_end_date + 1, 'infinity'::date),
        '[)'
      ) && daterange(
        NEW.effective_start_date,
        COALESCE(NEW.effective_end_date + 1, 'infinity'::date),
        '[)'
      )
  ) THEN
    RAISE EXCEPTION
      'overlapping POS source period for brand %, store %',
      NEW.brand_key,
      NEW.store_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pos_store_source_periods_no_overlap
  ON public.pos_store_source_periods;

CREATE TRIGGER pos_store_source_periods_no_overlap
BEFORE INSERT OR UPDATE
ON public.pos_store_source_periods
FOR EACH ROW
EXECUTE FUNCTION public.reject_overlapping_pos_source_periods();

CREATE TABLE IF NOT EXISTS public.toast_store_configs (
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  restaurant_guid uuid NOT NULL,
  management_set_guid uuid NOT NULL,
  restaurant_set_guid uuid NOT NULL,
  timezone text NOT NULL DEFAULT 'America/New_York',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, store_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS toast_store_configs_restaurant_guid_idx
  ON public.toast_store_configs (restaurant_guid);

CREATE TABLE IF NOT EXISTS public.pos_ingestion_run_steps (
  id bigserial PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES public.plum_ingestion_runs (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  source_system text NOT NULL,
  metric_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  rows_attempted integer NOT NULL DEFAULT 0,
  rows_upserted integer NOT NULL DEFAULT 0,
  rows_failed integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  error_text text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pos_ingestion_run_steps_source_check
    CHECK (source_system = ANY (
      ARRAY['plum_pos'::text, 'altametrics'::text, 'toast_pos'::text]
    )),
  CONSTRAINT pos_ingestion_run_steps_metric_check
    CHECK (metric_type = ANY (ARRAY['sales'::text, 'labor'::text])),
  CONSTRAINT pos_ingestion_run_steps_status_check
    CHECK (status = ANY (
      ARRAY[
        'pending'::text,
        'running'::text,
        'succeeded'::text,
        'skipped'::text,
        'failed'::text
      ]
    )),
  CONSTRAINT pos_ingestion_run_steps_counts_check
    CHECK (
      rows_attempted >= 0
      AND rows_upserted >= 0
      AND rows_failed >= 0
    ),
  CONSTRAINT pos_ingestion_run_steps_unique
    UNIQUE (run_id, business_date, source_system, metric_type)
);

CREATE INDEX IF NOT EXISTS pos_ingestion_run_steps_run_idx
  ON public.pos_ingestion_run_steps (run_id, business_date, source_system);

CREATE TABLE IF NOT EXISTS public.toast_ingestion_responses (
  id bigserial PRIMARY KEY,
  run_id bigint REFERENCES public.plum_ingestion_runs (id) ON DELETE SET NULL,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  operation_name text NOT NULL,
  request_variables jsonb NOT NULL DEFAULT '{}'::jsonb,
  http_status integer,
  response_body jsonb,
  response_sha256 text,
  parse_status text NOT NULL,
  error_text text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT toast_ingestion_responses_parse_status_check
    CHECK (parse_status = ANY (
      ARRAY['parsed'::text, 'incomplete'::text, 'failed'::text]
    )),
  CONSTRAINT toast_ingestion_responses_http_status_check
    CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599)
);

CREATE INDEX IF NOT EXISTS toast_ingestion_responses_lookup_idx
  ON public.toast_ingestion_responses (
    brand_key,
    store_id,
    business_date,
    fetched_at DESC
  );

CREATE TABLE IF NOT EXISTS public.toast_daily_store_metrics (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  trans_count integer,
  net_sales numeric(14, 2),
  gross_sales numeric(14, 2),
  tax numeric(14, 2),
  discount_amount numeric(14, 2),
  no_data boolean NOT NULL DEFAULT false,
  complete_for_daily_sales boolean NOT NULL DEFAULT false,
  missing_metrics text[] NOT NULL DEFAULT '{}'::text[],
  response_id bigint REFERENCES public.toast_ingestion_responses (id) ON DELETE SET NULL,
  scraped_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT toast_daily_store_metrics_nonnegative_check
    CHECK (
      trans_count IS NULL OR trans_count >= 0
    ),
  CONSTRAINT toast_daily_store_metrics_unique
    UNIQUE (brand_key, store_id, business_date)
);

CREATE TABLE IF NOT EXISTS public.toast_hourly_store_metrics (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  hour_index smallint NOT NULL,
  trans_count integer,
  net_sales numeric(14, 2),
  gross_sales numeric(14, 2),
  tax numeric(14, 2),
  response_id bigint REFERENCES public.toast_ingestion_responses (id) ON DELETE SET NULL,
  scraped_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT toast_hourly_store_metrics_hour_check
    CHECK (hour_index BETWEEN 0 AND 23),
  CONSTRAINT toast_hourly_store_metrics_nonnegative_check
    CHECK (
      trans_count IS NULL OR trans_count >= 0
    ),
  CONSTRAINT toast_hourly_store_metrics_unique
    UNIQUE (brand_key, store_id, business_date, hour_index)
);

ALTER TABLE public.plum_ingestion_runs
  DROP CONSTRAINT IF EXISTS plum_ingestion_runs_source_used_check;

ALTER TABLE public.plum_ingestion_runs
  ADD CONSTRAINT plum_ingestion_runs_source_used_check
  CHECK (source_used = ANY (
    ARRAY[
      'plum_pos'::text,
      'altametrics'::text,
      'toast_pos'::text,
      'mixed'::text
    ]
  ));

ALTER TABLE public.plum_daily_store_sales
  DROP CONSTRAINT IF EXISTS plum_daily_store_sales_source_check;

ALTER TABLE public.plum_daily_store_sales
  ADD CONSTRAINT plum_daily_store_sales_source_check
  CHECK (source = ANY (
    ARRAY['plum_pos'::text, 'altametrics'::text, 'toast_pos'::text]
  ));

ALTER TABLE public.plum_ingestion_sales_anomalies
  DROP CONSTRAINT IF EXISTS plum_ingestion_sales_anomalies_source_check;

ALTER TABLE public.plum_ingestion_sales_anomalies
  ADD CONSTRAINT plum_ingestion_sales_anomalies_source_check
  CHECK (source = ANY (
    ARRAY['plum_pos'::text, 'altametrics'::text, 'toast_pos'::text]
  ));

INSERT INTO public.toast_store_configs (
  brand_key,
  store_id,
  restaurant_guid,
  management_set_guid,
  restaurant_set_guid,
  timezone,
  enabled
)
SELECT
  'rusty_taco',
  stores.id,
  '88be5112-a157-4301-9287-4d9a00a88428'::uuid,
  'fabad880-a401-4365-8be8-99279c4af6c2'::uuid,
  '92ea5887-a344-4b55-a265-5513114e61ee'::uuid,
  'America/New_York',
  true
FROM public.stores
WHERE stores.brand_key = 'rusty_taco'
  AND stores.store_key = '3959'
ON CONFLICT (brand_key, store_id)
DO UPDATE SET
  restaurant_guid = EXCLUDED.restaurant_guid,
  management_set_guid = EXCLUDED.management_set_guid,
  restaurant_set_guid = EXCLUDED.restaurant_set_guid,
  timezone = EXCLUDED.timezone,
  enabled = EXCLUDED.enabled,
  updated_at = now();

UPDATE public.pos_store_source_periods period
SET
  source_system = 'toast_pos',
  effective_end_date = NULL,
  enabled = true,
  updated_at = now()
FROM public.stores
WHERE stores.brand_key = 'rusty_taco'
  AND stores.store_key = '3959'
  AND period.brand_key = stores.brand_key
  AND period.store_id = stores.id
  AND period.effective_start_date = DATE '2026-08-11';

INSERT INTO public.pos_store_source_periods (
  brand_key,
  store_id,
  source_system,
  effective_start_date,
  effective_end_date,
  enabled
)
SELECT
  'rusty_taco',
  stores.id,
  'toast_pos',
  DATE '2026-08-11',
  NULL,
  true
FROM public.stores
WHERE stores.brand_key = 'rusty_taco'
  AND stores.store_key = '3959'
  AND NOT EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = stores.brand_key
      AND period.store_id = stores.id
      AND period.effective_start_date = DATE '2026-08-11'
  );

COMMIT;
