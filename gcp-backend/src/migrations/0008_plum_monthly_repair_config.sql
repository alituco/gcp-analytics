ALTER TABLE public.plum_ingestion_configs
  ADD COLUMN IF NOT EXISTS monthly_repair_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS monthly_repair_day_of_week integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS monthly_repair_time_local text NOT NULL DEFAULT '04:00',
  ADD COLUMN IF NOT EXISTS monthly_repair_lookback_days integer NOT NULL DEFAULT 30;

ALTER TABLE public.plum_ingestion_runs
  DROP CONSTRAINT IF EXISTS plum_ingestion_runs_trigger_type_check;

ALTER TABLE public.plum_ingestion_runs
  ADD CONSTRAINT plum_ingestion_runs_trigger_type_check
  CHECK (trigger_type = ANY (ARRAY['manual'::text, 'scheduled'::text, 'dry_run'::text, 'monthly_repair'::text]));
