ALTER TABLE public.mooyah_plum_franchisees
  ADD COLUMN IF NOT EXISTS dsr_included boolean NOT NULL DEFAULT true;
