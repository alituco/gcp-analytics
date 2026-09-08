BEGIN;

-- Drive-through availability is a site attribute, not a service/bar model.
-- Keep the legacy service_bar_model column for compatibility while giving the
-- application a typed field for the Yes/No value shown in Store Profiles.
ALTER TABLE public.store_site_profile
  ADD COLUMN IF NOT EXISTS has_drive_through boolean;

COMMENT ON COLUMN public.store_site_profile.has_drive_through IS
  'Whether the store has a drive-through. Dunn values were initially derived from profile notes; an absent drive-through mention was approved as No.';

-- Backfill every active Dunn store. A positive drive-thru/drive-through mention
-- in the existing notes means Yes; all other active Dunn stores mean No. This is
-- deliberately fill-only so rerunning the migration cannot overwrite a later
-- manual correction made through Store Profiles.
INSERT INTO public.store_site_profile (
  store_id,
  has_drive_through,
  source_file,
  source_sheet,
  updated_by_user_id,
  updated_at
)
SELECT
  store.id,
  COALESCE(profile.notes, '') ~* 'drive[[:space:]-]*(thru|through)',
  'Dunn store profile notes reviewed 2026-09-06',
  'Drive Through classification',
  (
    SELECT id
    FROM public.users
    WHERE lower(email) = 'alialtaraif@gmail.com'
      AND role = 'admin'
      AND is_active = true
    LIMIT 1
  ),
  now()
FROM public.stores store
LEFT JOIN public.store_site_profile profile
  ON profile.store_id = store.id
WHERE store.brand_key = 'dunn_brothers'
  AND store.is_active = true
ON CONFLICT (store_id) DO UPDATE SET
  has_drive_through = EXCLUDED.has_drive_through,
  updated_by_user_id = COALESCE(
    EXCLUDED.updated_by_user_id,
    store_site_profile.updated_by_user_id
  ),
  updated_at = now()
WHERE store_site_profile.has_drive_through IS NULL;

COMMIT;
