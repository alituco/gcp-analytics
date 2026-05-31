ALTER TABLE public.report_delivery_configs
  ADD COLUMN IF NOT EXISTS email_subject_template text,
  ADD COLUMN IF NOT EXISTS email_body_template text;

ALTER TABLE public.plum_ingestion_configs
  ADD COLUMN IF NOT EXISTS dry_run_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS dry_run_times_local text[] NOT NULL DEFAULT ARRAY['17:00','20:00','23:00']::text[],
  ADD COLUMN IF NOT EXISTS primary_ingestion_time_local text NOT NULL DEFAULT '01:00',
  ADD COLUMN IF NOT EXISTS refresh_ingestion_time_local text NOT NULL DEFAULT '03:00',
  ADD COLUMN IF NOT EXISTS alert_recipients text[] NOT NULL DEFAULT ARRAY[]::text[];

ALTER TABLE public.plum_ingestion_runs
  DROP CONSTRAINT IF EXISTS plum_ingestion_runs_trigger_type_check;

ALTER TABLE public.plum_ingestion_runs
  ADD CONSTRAINT plum_ingestion_runs_trigger_type_check
  CHECK (trigger_type = ANY (ARRAY['manual'::text, 'scheduled'::text, 'dry_run'::text]));
