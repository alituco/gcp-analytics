BEGIN;

-- Source evidence outlives the current financial projection. No FK to payments:
-- failed/incomplete extractions must also be archivable before financial import.
CREATE TABLE IF NOT EXISTS public.ezcater_portal_source_snapshots (
  id uuid PRIMARY KEY,
  payment_id text NOT NULL CHECK(payment_id ~ '^[0-9]{1,20}$'),
  snapshot_id text NOT NULL CHECK(snapshot_id ~ '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$'),
  brand_key text NOT NULL CHECK(brand_key IN ('rusty_taco','dunn_brothers','mooyah','unmapped')),
  store_id bigint REFERENCES public.stores(id),
  s3_bucket text NOT NULL,
  s3_prefix text NOT NULL,
  source_path text NOT NULL,
  manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[0-9a-f]{64}$'),
  files jsonb NOT NULL CHECK(jsonb_typeof(files)='array'),
  upload_status text NOT NULL DEFAULT 'pending' CHECK(upload_status IN ('pending','uploading','uploaded','failed')),
  validation_status text NOT NULL CHECK(validation_status IN ('matched','needs_review','incomplete')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  last_error text,
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  uploaded_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(payment_id,snapshot_id),
  UNIQUE(s3_bucket,s3_prefix),
  CHECK((upload_status='uploaded') = (uploaded_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ezcater_portal_source_snapshots_status_idx
 ON public.ezcater_portal_source_snapshots(upload_status,updated_at DESC);
ALTER TABLE public.ezcater_portal_payments ADD COLUMN IF NOT EXISTS source_snapshot_id uuid
 REFERENCES public.ezcater_portal_source_snapshots(id);
ALTER TABLE public.ezcater_portal_run_payments ADD COLUMN IF NOT EXISTS source_snapshot_id uuid
 REFERENCES public.ezcater_portal_source_snapshots(id);
COMMENT ON TABLE public.ezcater_portal_source_snapshots IS
 'Immutable source file inventory and durable S3 upload checkpoints. Uploaded does not mean financially validated. Auth/session files are never included.';
COMMIT;
