BEGIN;

-- Local/staging orchestration only. Schedules are opt-in and disabled by default.
CREATE TABLE IF NOT EXISTS public.ezcater_portal_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false,
  weekday integer NOT NULL DEFAULT 1 CHECK (weekday BETWEEN 0 AND 6),
  time_local text NOT NULL DEFAULT '10:00' CHECK (time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text NOT NULL DEFAULT 'America/Phoenix',
  schedule_cursor date,
  updated_by bigint REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ezcater_portal_settings(id) VALUES(true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ezcater_portal_runs (
  id uuid PRIMARY KEY,
  trigger text NOT NULL CHECK (trigger IN ('manual','scheduled','local_import')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','needs_verification','needs_review','failed','succeeded')),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  schedule_slot date UNIQUE,
  requested_by bigint REFERENCES public.users(id),
  payment_count integer CHECK (payment_count >= 0),
  discovered_through date,
  completed_payments integer NOT NULL DEFAULT 0 CHECK (completed_payments >= 0),
  order_count integer NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  heartbeat_at timestamptz,
  attempt integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ezcater_portal_runs_recent ON public.ezcater_portal_runs(created_at DESC);
CREATE TABLE IF NOT EXISTS public.ezcater_portal_run_payments (
  run_id uuid NOT NULL REFERENCES public.ezcater_portal_runs(id) ON DELETE CASCADE,
  payment_id text NOT NULL CHECK(payment_id ~ '^[0-9]{1,20}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','downloaded','imported','failed','needs_review')),
  snapshot_path text,
  order_count integer NOT NULL DEFAULT 0,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(run_id,payment_id)
);
CREATE TABLE IF NOT EXISTS public.ezcater_portal_worker (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  heartbeat_at timestamptz NOT NULL,
  instance_id text NOT NULL
);
CREATE TABLE IF NOT EXISTS public.ezcater_portal_alerts (
  id uuid PRIMARY KEY,
  run_id uuid REFERENCES public.ezcater_portal_runs(id),
  kind text NOT NULL,
  message text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by bigint REFERENCES public.users(id),
  notification_status text NOT NULL DEFAULT 'local_only'
    CHECK (notification_status IN ('local_only','pending','sent','failed')),
  notification_attempts integer NOT NULL DEFAULT 0,
  notification_error text
);

COMMIT;
