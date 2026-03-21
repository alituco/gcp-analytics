BEGIN;

ALTER TABLE public.plum_ingestion_runs
ADD COLUMN IF NOT EXISTS source_used text;

UPDATE public.plum_ingestion_runs
SET source_used = 'plum_pos'
WHERE source_used IS NULL;

ALTER TABLE public.plum_ingestion_runs
ALTER COLUMN source_used SET DEFAULT 'plum_pos';

ALTER TABLE public.plum_ingestion_runs
ALTER COLUMN source_used SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'plum_ingestion_runs_source_used_check'
      AND conrelid = 'public.plum_ingestion_runs'::regclass
  ) THEN
    ALTER TABLE public.plum_ingestion_runs
    ADD CONSTRAINT plum_ingestion_runs_source_used_check
    CHECK (source_used = ANY (ARRAY['plum_pos'::text, 'altametrics'::text]));
  END IF;
END $$;

COMMIT;
