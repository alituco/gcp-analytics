BEGIN;
SET LOCAL lock_timeout='3s';

-- Keep hourly collection independent of daily ingestion, labor, and invoicing.
-- An expiring lease works across CLI and scheduled workers even on pooled Neon.
CREATE TABLE IF NOT EXISTS public.plum_hourly_jobs (
  brand_key text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  start_date date NOT NULL,
  extra_dates date[] NOT NULL DEFAULT '{}',
  pilot jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(pilot)='array'),
  verified_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_finished_at timestamptz,
  last_status text,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL))
);

INSERT INTO public.plum_hourly_jobs (brand_key,start_date)
VALUES ('rusty_taco','2026-04-12') ON CONFLICT DO NOTHING;

-- One atomic native dashboard response per store-day. Failed attempts are
-- resumable checkpoints, never zero sales. A bad refresh keeps the prior array.
CREATE TABLE IF NOT EXISTS public.plum_hourly_reports (
  brand_key text NOT NULL,
  store_id bigint NOT NULL REFERENCES public.stores(id),
  business_date date NOT NULL,
  site_id bigint,
  hours jsonb,
  scraped_at timestamptz,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  failure_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_key,store_id,business_date),
  CHECK ((hours IS NULL AND scraped_at IS NULL AND site_id IS NULL AND last_error IS NOT NULL)
      OR (hours IS NOT NULL AND jsonb_typeof(hours)='array' AND jsonb_array_length(hours)>0
          AND scraped_at IS NOT NULL AND site_id IS NOT NULL AND site_id>0)),
  CHECK ((last_error IS NULL AND failure_count=0)
      OR (last_error IS NOT NULL AND failure_count>0))
);

CREATE OR REPLACE VIEW public.plum_hourly_sales AS
SELECT r.brand_key,r.store_id,r.business_date,b.hour,b."netCents"::numeric/100 AS net_sales,
       b.checks AS trans_count,r.site_id,r.scraped_at
FROM public.plum_hourly_reports r
CROSS JOIN LATERAL jsonb_to_recordset(r.hours) b(hour integer,"netCents" bigint,checks integer);
COMMIT;
