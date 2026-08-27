BEGIN;

ALTER TABLE public.toast_store_configs
  ADD COLUMN IF NOT EXISTS report_group_id text,
  ADD COLUMN IF NOT EXISTS report_location_token text;

UPDATE public.toast_store_configs config
SET
  report_group_id = '1800000000087688971',
  updated_at = now()
FROM public.stores store
WHERE config.brand_key = 'rusty_taco'
  AND config.store_id = store.id
  AND store.brand_key = 'rusty_taco'
  AND store.store_key = '3959';

ALTER TABLE public.toast_daily_store_metrics
  ADD COLUMN IF NOT EXISTS guest_count integer,
  ADD COLUMN IF NOT EXISTS item_count numeric(14, 3),
  ADD COLUMN IF NOT EXISTS refund_amount numeric(14, 2),
  ADD COLUMN IF NOT EXISTS tip_amount numeric(14, 2);

ALTER TABLE public.toast_hourly_store_metrics
  ADD COLUMN IF NOT EXISTS guest_count integer;

CREATE TABLE IF NOT EXISTS public.toast_daily_store_breakdown_metrics (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  section_key text NOT NULL,
  row_index smallint NOT NULL,
  dimension_key text NOT NULL,
  dimension_name text,
  order_count integer,
  payment_count integer,
  guest_count integer,
  item_count numeric(14, 3),
  gross_sales numeric(14, 2),
  net_sales numeric(14, 2),
  tax_amount numeric(14, 2),
  discount_amount numeric(14, 2),
  refund_amount numeric(14, 2),
  tip_amount numeric(14, 2),
  total_amount numeric(14, 2),
  raw_metrics jsonb NOT NULL,
  response_id bigint REFERENCES public.toast_ingestion_responses (id) ON DELETE SET NULL,
  scraped_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT toast_daily_store_breakdown_metrics_row_index_check
    CHECK (row_index >= 0),
  CONSTRAINT toast_daily_store_breakdown_metrics_unique
    UNIQUE (brand_key, store_id, business_date, section_key, row_index)
);

CREATE INDEX IF NOT EXISTS toast_daily_store_breakdown_metrics_lookup_idx
  ON public.toast_daily_store_breakdown_metrics (
    brand_key,
    store_id,
    business_date,
    section_key
  );

CREATE TABLE IF NOT EXISTS public.pos_daily_store_sales_canonical (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores (id) ON DELETE CASCADE,
  business_date date NOT NULL,
  trans_count integer NOT NULL,
  net_sales numeric(14, 2) NOT NULL,
  gross_sales numeric(14, 2) NOT NULL,
  tax numeric(14, 2) NOT NULL,
  no_data boolean NOT NULL DEFAULT false,
  source_system text NOT NULL,
  source_sales_row_id bigint REFERENCES public.plum_daily_store_sales (id) ON DELETE CASCADE,
  source_response_id bigint REFERENCES public.toast_ingestion_responses (id) ON DELETE SET NULL,
  source_run_id bigint REFERENCES public.plum_ingestion_runs (id) ON DELETE SET NULL,
  source_scraped_at timestamptz NOT NULL,
  selection_rule text NOT NULL,
  quality_status text NOT NULL,
  selected_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pos_daily_store_sales_canonical_source_check
    CHECK (source_system = ANY (
      ARRAY['plum_pos'::text, 'altametrics'::text, 'toast_pos'::text]
    )),
  CONSTRAINT pos_daily_store_sales_canonical_quality_check
    CHECK (quality_status = ANY (
      ARRAY['complete'::text, 'no_data'::text]
    )),
  CONSTRAINT pos_daily_store_sales_canonical_nonnegative_check
    CHECK (trans_count >= 0),
  CONSTRAINT pos_daily_store_sales_canonical_unique
    UNIQUE (brand_key, store_id, business_date)
);

CREATE INDEX IF NOT EXISTS pos_daily_store_sales_canonical_date_idx
  ON public.pos_daily_store_sales_canonical (brand_key, business_date, store_id);

CREATE OR REPLACE FUNCTION public.sync_plum_daily_store_sales_to_pos_canonical()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  selected_by_period boolean;
  toast_selected_for_date boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.pos_daily_store_sales_canonical canonical
    WHERE canonical.brand_key = OLD.brand_key
      AND canonical.store_id = OLD.store_id
      AND canonical.business_date = OLD.business_date
      AND canonical.source_sales_row_id = OLD.id;
    RETURN OLD;
  END IF;

  -- Toast is selected from its source-specific daily table below. The legacy
  -- Toast write remains only for compatibility with readers not yet migrated.
  IF NEW.source = 'toast_pos' THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = NEW.brand_key
      AND period.store_id = NEW.store_id
      AND period.source_system = 'toast_pos'
      AND period.enabled = true
      AND period.effective_start_date <= NEW.business_date
      AND (
        period.effective_end_date IS NULL
        OR period.effective_end_date >= NEW.business_date
      )
  ) INTO toast_selected_for_date;

  IF toast_selected_for_date THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = NEW.brand_key
      AND period.store_id = NEW.store_id
      AND period.source_system = NEW.source
      AND period.enabled = true
      AND period.effective_start_date <= NEW.business_date
      AND (
        period.effective_end_date IS NULL
        OR period.effective_end_date >= NEW.business_date
      )
  ) INTO selected_by_period;

  INSERT INTO public.pos_daily_store_sales_canonical (
    brand_key,
    store_id,
    business_date,
    trans_count,
    net_sales,
    gross_sales,
    tax,
    no_data,
    source_system,
    source_sales_row_id,
    source_response_id,
    source_run_id,
    source_scraped_at,
    selection_rule,
    quality_status,
    selected_at
  )
  VALUES (
    NEW.brand_key,
    NEW.store_id,
    NEW.business_date,
    NEW.trans_count,
    NEW.net_sales,
    NEW.gross_sales,
    NEW.tax,
    NEW.no_data,
    NEW.source,
    NEW.id,
    NULL,
    NULL,
    NEW.scraped_at,
    CASE
      WHEN selected_by_period THEN 'pos_store_source_periods'
      ELSE 'default_source'
    END,
    CASE WHEN NEW.no_data THEN 'no_data' ELSE 'complete' END,
    now()
  )
  ON CONFLICT (brand_key, store_id, business_date)
  DO UPDATE SET
    trans_count = EXCLUDED.trans_count,
    net_sales = EXCLUDED.net_sales,
    gross_sales = EXCLUDED.gross_sales,
    tax = EXCLUDED.tax,
    no_data = EXCLUDED.no_data,
    source_system = EXCLUDED.source_system,
    source_sales_row_id = EXCLUDED.source_sales_row_id,
    source_response_id = EXCLUDED.source_response_id,
    source_run_id = EXCLUDED.source_run_id,
    source_scraped_at = EXCLUDED.source_scraped_at,
    selection_rule = EXCLUDED.selection_rule,
    quality_status = EXCLUDED.quality_status,
    selected_at = EXCLUDED.selected_at,
    updated_at = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS plum_daily_store_sales_sync_pos_canonical
  ON public.plum_daily_store_sales;

CREATE TRIGGER plum_daily_store_sales_sync_pos_canonical
AFTER INSERT OR UPDATE OR DELETE
ON public.plum_daily_store_sales
FOR EACH ROW
EXECUTE FUNCTION public.sync_plum_daily_store_sales_to_pos_canonical();

CREATE OR REPLACE FUNCTION public.sync_toast_daily_store_metrics_to_pos_canonical()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  response_run_id bigint;
  selected_by_period boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.pos_daily_store_sales_canonical canonical
    WHERE canonical.brand_key = OLD.brand_key
      AND canonical.store_id = OLD.store_id
      AND canonical.business_date = OLD.business_date
      AND canonical.source_system = 'toast_pos';
    RETURN OLD;
  END IF;

  IF NOT NEW.complete_for_daily_sales THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = NEW.brand_key
      AND period.store_id = NEW.store_id
      AND period.source_system = 'toast_pos'
      AND period.enabled = true
      AND period.effective_start_date <= NEW.business_date
      AND (
        period.effective_end_date IS NULL
        OR period.effective_end_date >= NEW.business_date
      )
  ) INTO selected_by_period;

  IF NOT selected_by_period THEN
    RETURN NEW;
  END IF;

  SELECT response.run_id
  INTO response_run_id
  FROM public.toast_ingestion_responses response
  WHERE response.id = NEW.response_id;

  INSERT INTO public.pos_daily_store_sales_canonical (
    brand_key,
    store_id,
    business_date,
    trans_count,
    net_sales,
    gross_sales,
    tax,
    no_data,
    source_system,
    source_sales_row_id,
    source_response_id,
    source_run_id,
    source_scraped_at,
    selection_rule,
    quality_status,
    selected_at
  )
  VALUES (
    NEW.brand_key,
    NEW.store_id,
    NEW.business_date,
    NEW.trans_count,
    NEW.net_sales,
    NEW.gross_sales,
    NEW.tax,
    NEW.no_data,
    'toast_pos',
    NULL,
    NEW.response_id,
    response_run_id,
    NEW.scraped_at,
    'pos_store_source_periods',
    CASE WHEN NEW.no_data THEN 'no_data' ELSE 'complete' END,
    now()
  )
  ON CONFLICT (brand_key, store_id, business_date)
  DO UPDATE SET
    trans_count = EXCLUDED.trans_count,
    net_sales = EXCLUDED.net_sales,
    gross_sales = EXCLUDED.gross_sales,
    tax = EXCLUDED.tax,
    no_data = EXCLUDED.no_data,
    source_system = EXCLUDED.source_system,
    source_sales_row_id = EXCLUDED.source_sales_row_id,
    source_response_id = EXCLUDED.source_response_id,
    source_run_id = EXCLUDED.source_run_id,
    source_scraped_at = EXCLUDED.source_scraped_at,
    selection_rule = EXCLUDED.selection_rule,
    quality_status = EXCLUDED.quality_status,
    selected_at = EXCLUDED.selected_at,
    updated_at = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS toast_daily_store_metrics_sync_pos_canonical
  ON public.toast_daily_store_metrics;

CREATE TRIGGER toast_daily_store_metrics_sync_pos_canonical
AFTER INSERT OR UPDATE OR DELETE
ON public.toast_daily_store_metrics
FOR EACH ROW
EXECUTE FUNCTION public.sync_toast_daily_store_metrics_to_pos_canonical();

DELETE FROM public.pos_daily_store_sales_canonical canonical
USING public.pos_store_source_periods period
WHERE canonical.brand_key = period.brand_key
  AND canonical.store_id = period.store_id
  AND canonical.source_system <> 'toast_pos'
  AND period.source_system = 'toast_pos'
  AND period.enabled = true
  AND period.effective_start_date <= canonical.business_date
  AND (
    period.effective_end_date IS NULL
    OR period.effective_end_date >= canonical.business_date
  );

INSERT INTO public.pos_daily_store_sales_canonical (
  brand_key,
  store_id,
  business_date,
  trans_count,
  net_sales,
  gross_sales,
  tax,
  no_data,
  source_system,
  source_sales_row_id,
  source_response_id,
  source_run_id,
  source_scraped_at,
  selection_rule,
  quality_status,
  selected_at
)
SELECT
  sales.brand_key,
  sales.store_id,
  sales.business_date,
  sales.trans_count,
  sales.net_sales,
  sales.gross_sales,
  sales.tax,
  sales.no_data,
  sales.source,
  sales.id,
  NULL,
  NULL,
  sales.scraped_at,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM public.pos_store_source_periods period
      WHERE period.brand_key = sales.brand_key
        AND period.store_id = sales.store_id
        AND period.source_system = sales.source
        AND period.enabled = true
        AND period.effective_start_date <= sales.business_date
        AND (
          period.effective_end_date IS NULL
          OR period.effective_end_date >= sales.business_date
        )
    ) THEN 'pos_store_source_periods'
    ELSE 'default_source'
  END,
  CASE WHEN sales.no_data THEN 'no_data' ELSE 'complete' END,
  now()
FROM public.plum_daily_store_sales sales
WHERE sales.source <> 'toast_pos'
  AND NOT EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = sales.brand_key
      AND period.store_id = sales.store_id
      AND period.source_system = 'toast_pos'
      AND period.enabled = true
      AND period.effective_start_date <= sales.business_date
      AND (
        period.effective_end_date IS NULL
        OR period.effective_end_date >= sales.business_date
      )
  )
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  trans_count = EXCLUDED.trans_count,
  net_sales = EXCLUDED.net_sales,
  gross_sales = EXCLUDED.gross_sales,
  tax = EXCLUDED.tax,
  no_data = EXCLUDED.no_data,
  source_system = EXCLUDED.source_system,
  source_sales_row_id = EXCLUDED.source_sales_row_id,
  source_response_id = EXCLUDED.source_response_id,
  source_run_id = EXCLUDED.source_run_id,
  source_scraped_at = EXCLUDED.source_scraped_at,
  selection_rule = EXCLUDED.selection_rule,
  quality_status = EXCLUDED.quality_status,
  selected_at = EXCLUDED.selected_at,
  updated_at = now();

INSERT INTO public.pos_daily_store_sales_canonical (
  brand_key,
  store_id,
  business_date,
  trans_count,
  net_sales,
  gross_sales,
  tax,
  no_data,
  source_system,
  source_sales_row_id,
  source_response_id,
  source_run_id,
  source_scraped_at,
  selection_rule,
  quality_status,
  selected_at
)
SELECT
  metrics.brand_key,
  metrics.store_id,
  metrics.business_date,
  metrics.trans_count,
  metrics.net_sales,
  metrics.gross_sales,
  metrics.tax,
  metrics.no_data,
  'toast_pos',
  NULL,
  metrics.response_id,
  response.run_id,
  metrics.scraped_at,
  'pos_store_source_periods',
  CASE WHEN metrics.no_data THEN 'no_data' ELSE 'complete' END,
  now()
FROM public.toast_daily_store_metrics metrics
LEFT JOIN public.toast_ingestion_responses response
  ON response.id = metrics.response_id
WHERE metrics.complete_for_daily_sales = true
  AND EXISTS (
    SELECT 1
    FROM public.pos_store_source_periods period
    WHERE period.brand_key = metrics.brand_key
      AND period.store_id = metrics.store_id
      AND period.source_system = 'toast_pos'
      AND period.enabled = true
      AND period.effective_start_date <= metrics.business_date
      AND (
        period.effective_end_date IS NULL
        OR period.effective_end_date >= metrics.business_date
      )
  )
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  trans_count = EXCLUDED.trans_count,
  net_sales = EXCLUDED.net_sales,
  gross_sales = EXCLUDED.gross_sales,
  tax = EXCLUDED.tax,
  no_data = EXCLUDED.no_data,
  source_system = EXCLUDED.source_system,
  source_sales_row_id = EXCLUDED.source_sales_row_id,
  source_response_id = EXCLUDED.source_response_id,
  source_run_id = EXCLUDED.source_run_id,
  source_scraped_at = EXCLUDED.source_scraped_at,
  selection_rule = EXCLUDED.selection_rule,
  quality_status = EXCLUDED.quality_status,
  selected_at = EXCLUDED.selected_at,
  updated_at = now();

COMMIT;
