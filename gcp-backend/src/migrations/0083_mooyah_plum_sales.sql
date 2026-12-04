BEGIN;

-- The sales worker discovers restaurants from the MOOYAH Plum POS Dashboard.
INSERT INTO public.plum_ingestion_configs (
  brand_key, enabled, schedule_time_local, schedule_timezone,
  dry_run_enabled, dry_run_times_local, primary_ingestion_time_local,
  refresh_ingestion_time_local, alert_recipients
)
VALUES (
  'mooyah', false, '01:00', 'America/Los_Angeles',
  false, ARRAY['17:00','20:00','23:00']::text[], '01:00',
  '03:00', ARRAY[]::text[]
)
ON CONFLICT (brand_key) DO NOTHING;

COMMIT;
