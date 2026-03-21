BEGIN;

ALTER TABLE public.plum_daily_store_sales
ADD COLUMN IF NOT EXISTS source text;

UPDATE public.plum_daily_store_sales
SET source = 'plum_pos'
WHERE source IS NULL;

ALTER TABLE public.plum_daily_store_sales
ALTER COLUMN source SET DEFAULT 'plum_pos';

ALTER TABLE public.plum_daily_store_sales
ALTER COLUMN source SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'plum_daily_store_sales_source_check'
      AND conrelid = 'public.plum_daily_store_sales'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_sales
    ADD CONSTRAINT plum_daily_store_sales_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text]));
  END IF;
END $$;

COMMIT;
