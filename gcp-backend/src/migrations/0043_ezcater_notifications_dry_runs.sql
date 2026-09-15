BEGIN;
ALTER TABLE public.ezcater_portal_settings
  ADD COLUMN IF NOT EXISTS email_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_recipients text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.ezcater_portal_alerts
  ADD COLUMN IF NOT EXISTS notification_recipients text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS notification_message_id text,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.ezcater_portal_runs
  ADD COLUMN IF NOT EXISTS dry_run boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS not_before timestamptz,
  ADD COLUMN IF NOT EXISTS schedule_timezone text,
  ADD COLUMN IF NOT EXISTS result jsonb;
ALTER TABLE public.ezcater_portal_runs DROP CONSTRAINT IF EXISTS ezcater_portal_runs_status_check;
ALTER TABLE public.ezcater_portal_runs ADD CONSTRAINT ezcater_portal_runs_status_check
  CHECK(status IN ('queued','running','needs_verification','needs_review','failed','succeeded','cancelled'));
ALTER TABLE public.ezcater_portal_run_payments
  ADD COLUMN IF NOT EXISTS payment_amount numeric(20,2);
ALTER TABLE public.ezcater_portal_run_payments DROP CONSTRAINT IF EXISTS ezcater_portal_run_payments_status_check;
ALTER TABLE public.ezcater_portal_run_payments ADD CONSTRAINT ezcater_portal_run_payments_status_check
  CHECK(status IN ('pending','downloaded','imported','validated','failed','needs_review'));
CREATE INDEX IF NOT EXISTS ezcater_portal_runs_due ON public.ezcater_portal_runs(not_before,created_at) WHERE status='queued';
COMMIT;
