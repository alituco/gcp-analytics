BEGIN;

CREATE TABLE serving.dunn_item_mapping_runs (
  run_id bigint PRIMARY KEY REFERENCES public.plum_ingestion_runs(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('running','complete','failed')),
  claim uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  error text
);

CREATE TABLE serving.dunn_item_mapping_observations (
  run_id bigint NOT NULL REFERENCES serving.dunn_item_mapping_runs(run_id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  quantity numeric NOT NULL,
  net_cents bigint NOT NULL,
  retry_needed boolean NOT NULL,
  conflicting_totals boolean NOT NULL,
  shared_name boolean NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  candidates jsonb NOT NULL CHECK (jsonb_typeof(candidates)='array'),
  PRIMARY KEY (run_id,code)
);
CREATE INDEX dunn_item_mapping_observations_code ON serving.dunn_item_mapping_observations(code);

CREATE TABLE serving.dunn_xformity_item_mappings (
  code text PRIMARY KEY CHECK (code ~ '^[0-9]{1,60}$'),
  name text NOT NULL,
  plum_item_id text NOT NULL,
  plum_button_name text COLLATE "C" NOT NULL,
  source_run_id bigint REFERENCES serving.dunn_item_mapping_runs(run_id) ON DELETE SET NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plum_item_id,plum_button_name)
);

COMMIT;
