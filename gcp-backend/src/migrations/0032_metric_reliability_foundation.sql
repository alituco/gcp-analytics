BEGIN;

-- Metric availability is intentionally separate from POS sales routing. A store
-- can use Toast for sales while labor still comes from Plum (or is not connected).
CREATE TABLE IF NOT EXISTS public.store_metric_source_periods (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  metric_type text NOT NULL,
  availability_state text NOT NULL,
  source_system text,
  effective_start_date date NOT NULL,
  effective_end_date date,
  reason_code text,
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  updated_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_metric_source_periods_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE CASCADE,
  CONSTRAINT store_metric_source_periods_metric_check
    CHECK (metric_type = ANY (ARRAY['labor'::text, 'invoice_purchases'::text])),
  CONSTRAINT store_metric_source_periods_availability_check
    CHECK (availability_state = ANY (ARRAY[
      'expected'::text,
      'unverified'::text,
      'not_connected'::text,
      'not_supported'::text,
      'not_applicable'::text
    ])),
  CONSTRAINT store_metric_source_periods_source_check
    CHECK (
      availability_state <> 'expected'
      OR NULLIF(btrim(source_system), '') IS NOT NULL
    ),
  CONSTRAINT store_metric_source_periods_date_check
    CHECK (
      effective_end_date IS NULL
      OR effective_end_date >= effective_start_date
    ),
  CONSTRAINT store_metric_source_periods_unique_start
    UNIQUE (brand_key, store_id, metric_type, effective_start_date)
);

CREATE INDEX IF NOT EXISTS store_metric_source_periods_lookup_idx
  ON public.store_metric_source_periods (
    brand_key,
    metric_type,
    store_id,
    effective_start_date,
    effective_end_date
  )
  WHERE enabled = true;

CREATE OR REPLACE FUNCTION public.reject_overlapping_store_metric_source_periods()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT NEW.enabled THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext(NEW.brand_key || ':' || NEW.metric_type),
    (NEW.store_id % 2147483647)::integer
  );

  IF EXISTS (
    SELECT 1
    FROM public.store_metric_source_periods existing
    WHERE existing.brand_key = NEW.brand_key
      AND existing.store_id = NEW.store_id
      AND existing.metric_type = NEW.metric_type
      AND existing.enabled = true
      AND existing.id <> COALESCE(NEW.id, 0)
      -- Let an exact rerun reach the UNIQUE constraint/ON CONFLICT handler.
      AND NOT (
        TG_OP = 'INSERT'
        AND existing.effective_start_date = NEW.effective_start_date
      )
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
      'overlapping metric source period for brand %, store %, metric %',
      NEW.brand_key,
      NEW.store_id,
      NEW.metric_type;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS store_metric_source_periods_no_overlap
  ON public.store_metric_source_periods;

CREATE TRIGGER store_metric_source_periods_no_overlap
BEFORE INSERT OR UPDATE
ON public.store_metric_source_periods
FOR EACH ROW
EXECUTE FUNCTION public.reject_overlapping_store_metric_source_periods();

-- Policies are versioned/effective-dated so historical reliability decisions
-- can be reproduced after a threshold changes.
CREATE TABLE IF NOT EXISTS public.metric_quality_policies (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  metric_type text NOT NULL,
  policy_version text NOT NULL,
  effective_start_date date NOT NULL,
  effective_end_date date,
  complete_coverage_ratio numeric(5, 4) NOT NULL,
  partial_coverage_ratio numeric(5, 4) NOT NULL,
  freshness_lag_days integer NOT NULL,
  max_contiguous_gap_days integer NOT NULL,
  minimum_peer_stores integer NOT NULL,
  minimum_quartile_stores integer NOT NULL,
  invoice_activity_window_days integer,
  finalization_lag_days integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  approved_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_quality_policies_metric_check
    CHECK (metric_type = ANY (ARRAY['labor'::text, 'invoice_purchases'::text])),
  CONSTRAINT metric_quality_policies_date_check
    CHECK (
      effective_end_date IS NULL
      OR effective_end_date >= effective_start_date
    ),
  CONSTRAINT metric_quality_policies_threshold_check
    CHECK (
      complete_coverage_ratio BETWEEN 0 AND 1
      AND partial_coverage_ratio BETWEEN 0 AND 1
      AND complete_coverage_ratio >= partial_coverage_ratio
    ),
  CONSTRAINT metric_quality_policies_nonnegative_check
    CHECK (
      freshness_lag_days >= 0
      AND max_contiguous_gap_days >= 0
      AND minimum_peer_stores >= 1
      AND minimum_quartile_stores >= minimum_peer_stores
      AND finalization_lag_days >= 0
    ),
  CONSTRAINT metric_quality_policies_invoice_window_check
    CHECK (
      (metric_type = 'invoice_purchases' AND invoice_activity_window_days >= 1)
      OR (metric_type = 'labor' AND invoice_activity_window_days IS NULL)
    ),
  CONSTRAINT metric_quality_policies_unique_version
    UNIQUE (brand_key, metric_type, policy_version)
);

CREATE INDEX IF NOT EXISTS metric_quality_policies_lookup_idx
  ON public.metric_quality_policies (
    brand_key,
    metric_type,
    effective_start_date,
    effective_end_date
  )
  WHERE enabled = true;

CREATE OR REPLACE FUNCTION public.reject_overlapping_metric_quality_policies()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT NEW.enabled THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext(NEW.brand_key || ':' || NEW.metric_type || ':quality-policy')
  );

  IF EXISTS (
    SELECT 1
    FROM public.metric_quality_policies existing
    WHERE existing.brand_key = NEW.brand_key
      AND existing.metric_type = NEW.metric_type
      AND existing.enabled = true
      AND existing.id <> COALESCE(NEW.id, 0)
      -- Let an exact policy seed rerun reach ON CONFLICT.
      AND NOT (
        TG_OP = 'INSERT'
        AND existing.policy_version = NEW.policy_version
      )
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
      'overlapping metric quality policy for brand %, metric %',
      NEW.brand_key,
      NEW.metric_type;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS metric_quality_policies_no_overlap
  ON public.metric_quality_policies;

CREATE TRIGGER metric_quality_policies_no_overlap
BEFORE INSERT OR UPDATE
ON public.metric_quality_policies
FOR EACH ROW
EXECUTE FUNCTION public.reject_overlapping_metric_quality_policies();

-- One normalized result per store/source attempt. This is operational evidence;
-- it does not by itself prove that invoice activity exists.
CREATE TABLE IF NOT EXISTS public.metric_ingestion_store_observations (
  id bigserial PRIMARY KEY,
  observation_key text NOT NULL UNIQUE,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  metric_type text NOT NULL,
  source_system text NOT NULL,
  requested_start_date date NOT NULL,
  requested_end_date date NOT NULL,
  outcome text NOT NULL,
  records_received integer NOT NULL DEFAULT 0,
  records_upserted integer NOT NULL DEFAULT 0,
  http_status integer,
  source_run_type text,
  source_run_id bigint,
  error_code text,
  error_detail text,
  attempted_at timestamptz NOT NULL,
  completed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_ingestion_observations_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE CASCADE,
  CONSTRAINT metric_ingestion_observations_metric_check
    CHECK (metric_type = ANY (ARRAY['labor'::text, 'invoice_purchases'::text])),
  CONSTRAINT metric_ingestion_observations_outcome_check
    CHECK (outcome = ANY (ARRAY[
      'success_data'::text,
      'success_empty'::text,
      'source_no_data'::text,
      'failed'::text,
      'skipped'::text
    ])),
  CONSTRAINT metric_ingestion_observations_date_check
    CHECK (requested_end_date >= requested_start_date),
  CONSTRAINT metric_ingestion_observations_count_check
    CHECK (records_received >= 0 AND records_upserted >= 0),
  CONSTRAINT metric_ingestion_observations_http_check
    CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  CONSTRAINT metric_ingestion_observations_success_check
    CHECK (
      outcome <> 'success_empty'
      OR records_received = 0
    )
);

CREATE INDEX IF NOT EXISTS metric_ingestion_observations_lookup_idx
  ON public.metric_ingestion_store_observations (
    brand_key,
    metric_type,
    store_id,
    requested_end_date DESC,
    attempted_at DESC
  );

CREATE INDEX IF NOT EXISTS metric_ingestion_observations_failures_idx
  ON public.metric_ingestion_store_observations (
    brand_key,
    metric_type,
    attempted_at DESC
  )
  WHERE outcome = 'failed';

-- A zero may only become valid through a bounded, auditable attestation. An
-- attestation never turns an absent row or failed extraction into a zero.
CREATE TABLE IF NOT EXISTS public.metric_quality_attestations (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  metric_type text NOT NULL,
  attestation_type text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'active',
  reason text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_quality_attestations_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE CASCADE,
  CONSTRAINT metric_quality_attestations_metric_check
    CHECK (metric_type = ANY (ARRAY['labor'::text, 'invoice_purchases'::text])),
  CONSTRAINT metric_quality_attestations_type_check
    CHECK (attestation_type = 'verified_zero'),
  CONSTRAINT metric_quality_attestations_status_check
    CHECK (status = ANY (ARRAY['active'::text, 'revoked'::text, 'expired'::text])),
  CONSTRAINT metric_quality_attestations_date_check
    CHECK (end_date >= start_date),
  CONSTRAINT metric_quality_attestations_revocation_check
    CHECK (
      (status = 'revoked' AND revoked_at IS NOT NULL)
      OR (status <> 'revoked')
    )
);

CREATE INDEX IF NOT EXISTS metric_quality_attestations_lookup_idx
  ON public.metric_quality_attestations (
    brand_key,
    metric_type,
    store_id,
    start_date,
    end_date
  )
  WHERE status = 'active';

-- V1 policies. The exact invoice completeness rule additionally requires zero
-- uncovered rolling 14-day windows; the 95/80 ratios classify partial evidence.
INSERT INTO public.metric_quality_policies (
  brand_key,
  metric_type,
  policy_version,
  effective_start_date,
  complete_coverage_ratio,
  partial_coverage_ratio,
  freshness_lag_days,
  max_contiguous_gap_days,
  minimum_peer_stores,
  minimum_quartile_stores,
  invoice_activity_window_days,
  finalization_lag_days,
  metadata
)
SELECT
  brand.brand_key,
  metric.metric_type,
  'v1',
  CASE
    WHEN brand.brand_key = 'dunn_brothers' THEN DATE '2026-01-01'
    ELSE DATE '2025-01-01'
  END,
  0.95,
  0.80,
  2,
  2,
  5,
  8,
  CASE WHEN metric.metric_type = 'invoice_purchases' THEN 14 ELSE NULL END,
  CASE WHEN metric.metric_type = 'invoice_purchases' THEN 5 ELSE 0 END,
  CASE
    WHEN metric.metric_type = 'invoice_purchases' THEN jsonb_build_object(
      'invoiceCompletenessRule',
      'At least one active, non-no_data distinct invoice header in every trailing rolling 14-calendar-day window for each evaluated day.',
      'extractionEvidenceIsSeparate',
      true
    )
    ELSE jsonb_build_object(
      'laborCompleteCoveragePct',
      95,
      'laborPartialCoveragePct',
      80
    )
  END
FROM public.brands brand
CROSS JOIN (
  VALUES ('labor'::text), ('invoice_purchases'::text)
) AS metric(metric_type)
WHERE brand.brand_key IN ('rusty_taco', 'dunn_brothers')
ON CONFLICT (brand_key, metric_type, policy_version) DO NOTHING;

-- Rusty: seed the same 24-store reporting population used by the existing
-- Plum daily-sales report. Dulles switched sales to Toast on 2026-08-11, but
-- no replacement labor integration exists after that date.
WITH rusty_reporting_stores AS (
  SELECT DISTINCT store.id AS store_id, store.store_key
  FROM public.report_delivery_configs config
  JOIN public.report_delivery_selected_stores selected
    ON selected.config_id = config.id
  JOIN public.stores store
    ON store.brand_key = config.brand_key
   AND store.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(store.store_key, '0'), ''), '0')::integer =
       selected.store_id_num
  WHERE config.brand_key = 'rusty_taco'
    AND config.report_key = 'plum_daily_sales'
    AND config.is_active = true
    AND store.is_active = true
)
INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  effective_end_date,
  reason_code,
  reason
)
SELECT
  'rusty_taco',
  store_id,
  'labor',
  'expected',
  'plum_pos',
  DATE '2025-01-01',
  CASE WHEN store_key = '3959' THEN DATE '2026-08-10' ELSE NULL END,
  'reporting_roster_seed',
  'Seeded from the active Rusty Plum daily-sales reporting roster.'
FROM rusty_reporting_stores
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

WITH dulles AS (
  SELECT id AS store_id
  FROM public.stores
  WHERE brand_key = 'rusty_taco'
    AND store_key = '3959'
    AND is_active = true
)
INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  reason_code,
  reason
)
SELECT
  'rusty_taco',
  store_id,
  'labor',
  'not_connected',
  NULL,
  DATE '2026-08-11',
  'sales_source_changed_labor_not_connected',
  'Sales moved to Toast; no post-transition labor source is connected.'
FROM dulles
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

WITH rusty_reporting_stores AS (
  SELECT DISTINCT store.id AS store_id, store.store_key
  FROM public.report_delivery_configs config
  JOIN public.report_delivery_selected_stores selected
    ON selected.config_id = config.id
  JOIN public.stores store
    ON store.brand_key = config.brand_key
   AND store.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(store.store_key, '0'), ''), '0')::integer =
       selected.store_id_num
  WHERE config.brand_key = 'rusty_taco'
    AND config.report_key = 'plum_daily_sales'
    AND config.is_active = true
    AND store.is_active = true
)
INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  reason_code,
  reason
)
SELECT
  'rusty_taco',
  store_id,
  'invoice_purchases',
  CASE
    WHEN store_key IN ('3825', '3852', '3856', '3971') THEN 'unverified'
    ELSE 'expected'
  END,
  'plum_pos',
  DATE '2025-01-01',
  CASE
    WHEN store_key IN ('3825', '3852', '3856', '3971')
      THEN 'invoice_connection_requires_confirmation'
    ELSE 'reporting_roster_seed'
  END,
  CASE
    WHEN store_key IN ('3825', '3852', '3856', '3971')
      THEN 'No qualifying invoice activity was found; source enrollment requires business confirmation.'
    ELSE 'Seeded from the active Rusty Plum daily-sales reporting roster.'
  END
FROM rusty_reporting_stores
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

-- Dunn: enabled scheduled-ingestion stores are expected for labor. Active Dunn
-- stores outside that roster are explicitly not connected rather than missing.
INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  reason_code,
  reason
)
SELECT
  config.brand_key,
  config.store_id,
  'labor',
  'expected',
  'plum_pos',
  DATE '2026-01-01',
  'enabled_ingestion_roster_seed',
  'Seeded from the enabled Dunn Plum ingestion roster.'
FROM public.plum_ingestion_store_configs config
JOIN public.stores store
  ON store.brand_key = config.brand_key
 AND store.id = config.store_id
WHERE config.brand_key = 'dunn_brothers'
  AND config.enabled = true
  AND store.is_active = true
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  reason_code,
  reason
)
SELECT
  store.brand_key,
  store.id,
  'labor',
  'not_connected',
  NULL,
  DATE '2026-01-01',
  'not_in_enabled_ingestion_roster',
  'Active store is outside the enabled Dunn Plum ingestion roster.'
FROM public.stores store
WHERE store.brand_key = 'dunn_brothers'
  AND store.is_active = true
  AND NOT EXISTS (
    SELECT 1
    FROM public.plum_ingestion_store_configs config
    WHERE config.brand_key = store.brand_key
      AND config.store_id = store.id
      AND config.enabled = true
  )
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

-- Dunn invoice history is not ingested. Record unsupported for every active
-- store so the validation UI reports one brand capability, not missing stores.
INSERT INTO public.store_metric_source_periods (
  brand_key,
  store_id,
  metric_type,
  availability_state,
  source_system,
  effective_start_date,
  reason_code,
  reason
)
SELECT
  store.brand_key,
  store.id,
  'invoice_purchases',
  'not_supported',
  NULL,
  DATE '2026-01-01',
  'brand_invoice_integration_not_implemented',
  'Dunn invoice history is not currently ingested.'
FROM public.stores store
WHERE store.brand_key = 'dunn_brothers'
  AND store.is_active = true
ON CONFLICT (brand_key, store_id, metric_type, effective_start_date) DO NOTHING;

COMMIT;
