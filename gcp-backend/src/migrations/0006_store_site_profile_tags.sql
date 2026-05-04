-- Migration 0006: add tags column to store_site_profile
ALTER TABLE public.store_site_profile
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.store_site_profile.tags IS 'User-defined tag labels for filtering across dashboards, e.g. ARRAY[''drive-thru'',''corporate'']';
