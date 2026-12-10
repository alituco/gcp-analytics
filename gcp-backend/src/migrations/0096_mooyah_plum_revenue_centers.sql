BEGIN;

CREATE TABLE IF NOT EXISTS public.mooyah_plum_revenue_centers (
  store_id bigint NOT NULL REFERENCES public.stores(id),
  business_date date NOT NULL,
  source_run_id bigint NOT NULL REFERENCES public.plum_ingestion_runs(id),
  scraped_at timestamptz NOT NULL,
  centers jsonb NOT NULL CHECK (jsonb_typeof(centers)='array' AND jsonb_array_length(centers)>0),
  PRIMARY KEY (store_id,business_date)
);

COMMIT;
