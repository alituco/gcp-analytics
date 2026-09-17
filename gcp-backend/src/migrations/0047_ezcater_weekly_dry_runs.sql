BEGIN;
ALTER TABLE public.ezcater_portal_settings
  ADD COLUMN IF NOT EXISTS dry_run_schedule jsonb NOT NULL DEFAULT '{"enabled":false,"weekday":1,"timeLocal":"10:00","timezone":"America/Phoenix"}'::jsonb,
  ADD COLUMN IF NOT EXISTS dry_run_schedule_cursor date;
ALTER TABLE public.ezcater_portal_runs
  DROP CONSTRAINT IF EXISTS ezcater_portal_runs_account_key_schedule_slot_key;
CREATE UNIQUE INDEX IF NOT EXISTS ezcater_portal_runs_account_slot_mode
  ON public.ezcater_portal_runs(account_key,schedule_slot,dry_run);
COMMIT;
