BEGIN;

CREATE TABLE IF NOT EXISTS public.plum_ingestion_store_configs (
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, store_id),
  CONSTRAINT plum_ingestion_store_configs_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE CASCADE
);

-- Freeze the current Dunn operating roster from the most recent maximum-
-- coverage day. Future partial runs therefore cannot silently shrink the
-- expected store list.
WITH latest_dunn_date AS (
  SELECT max(business_date) AS business_date
  FROM public.plum_daily_store_sales
  WHERE brand_key = 'dunn_brothers'
),
coverage_by_date AS (
  SELECT
    sales.business_date,
    count(DISTINCT sales.store_id) FILTER (
      WHERE sales.trans_count > 0
         OR sales.net_sales > 0
         OR sales.gross_sales > 0
         OR sales.tax > 0
    ) AS store_count
  FROM public.plum_daily_store_sales sales
  CROSS JOIN latest_dunn_date latest
  WHERE sales.brand_key = 'dunn_brothers'
    AND sales.business_date >= latest.business_date - 35
  GROUP BY sales.business_date
),
baseline_date AS (
  SELECT business_date
  FROM coverage_by_date
  ORDER BY store_count DESC, business_date DESC
  LIMIT 1
)
INSERT INTO public.plum_ingestion_store_configs (brand_key, store_id, enabled)
SELECT DISTINCT sales.brand_key, sales.store_id, true
FROM public.plum_daily_store_sales sales
JOIN baseline_date baseline
  ON baseline.business_date = sales.business_date
WHERE sales.brand_key = 'dunn_brothers'
  AND (
    sales.trans_count > 0
    OR sales.net_sales > 0
    OR sales.gross_sales > 0
    OR sales.tax > 0
  )
ON CONFLICT (brand_key, store_id) DO NOTHING;

INSERT INTO public.plum_ingestion_configs (
  brand_key,
  enabled,
  schedule_time_local,
  schedule_timezone,
  dry_run_enabled,
  dry_run_times_local,
  primary_ingestion_time_local,
  refresh_ingestion_time_local,
  alert_recipients
)
VALUES (
  'dunn_brothers',
  false,
  '01:00',
  'America/Los_Angeles',
  true,
  ARRAY['17:00','20:00','23:00']::text[],
  '01:00',
  '03:00',
  ARRAY['aaltaraif@galacapitalpartners.com']::text[]
)
ON CONFLICT (brand_key) DO NOTHING;

ALTER TABLE public.plum_ingestion_runs
  DROP CONSTRAINT IF EXISTS plum_ingestion_runs_status_check;

ALTER TABLE public.plum_ingestion_runs
  ADD CONSTRAINT plum_ingestion_runs_status_check
  CHECK (
    status = ANY (
      ARRAY[
        'pending'::text,
        'running'::text,
        'succeeded'::text,
        'partial'::text,
        'failed'::text
      ]
    )
  );

COMMIT;
