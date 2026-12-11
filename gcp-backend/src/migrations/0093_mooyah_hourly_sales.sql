BEGIN;

ALTER TABLE public.plum_ingestion_runs ADD COLUMN IF NOT EXISTS mooyah_hourly_error text;

-- One native dashboard histogram per store-day. Replacing the complete array
-- atomically also removes any bins no longer included in a newer Plum report.
CREATE TABLE IF NOT EXISTS public.mooyah_plum_hourly_reports (
  store_id bigint NOT NULL REFERENCES public.stores(id),
  business_date date NOT NULL,
  source_run_id bigint NOT NULL REFERENCES public.plum_ingestion_runs(id),
  scraped_at timestamptz NOT NULL,
  hours jsonb NOT NULL CHECK (jsonb_typeof(hours)='array' AND jsonb_array_length(hours)>0),
  PRIMARY KEY (store_id,business_date)
);

CREATE OR REPLACE VIEW public.mooyah_plum_hourly_sales AS
SELECT r.store_id,r.business_date,b.hour,b."netCents"::numeric/100 AS net_sales,b.checks AS trans_count
FROM public.mooyah_plum_hourly_reports r
CROSS JOIN LATERAL jsonb_to_recordset(r.hours) b(hour integer,"netCents" bigint,checks integer);

COMMIT;
