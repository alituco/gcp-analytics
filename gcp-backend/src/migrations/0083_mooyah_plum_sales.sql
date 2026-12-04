BEGIN;

-- Candidate restaurants in the October 23, 2026 Plum POS Dashboard roster.
-- Store keys are the physical restaurant numbers used by public.stores.
-- The host mapping retains the original Plum code, site ID and franchise ID.
-- Omit lab sites and both records in each unresolved Prosper/Riverton pair.
CREATE TEMPORARY TABLE mooyah_plum_sales_candidates (
  store_key text PRIMARY KEY,
  display_name text NOT NULL
) ON COMMIT DROP;

INSERT INTO mooyah_plum_sales_candidates (store_key, display_name)
VALUES
  ('187', 'Irvine, CA'),
  ('204', 'Fort Worth (Alliance), TX'),
  ('257', 'Northborough, MA'),
  ('285', 'Provo, UT'),
  ('309', 'O''Fallon, MO'),
  ('313', 'Ocala, FL'),
  ('332', 'Wellington, FL'),
  ('338', 'Charlotte #338, NC'),
  ('351', 'Frisco (Hollyhock), TX'),
  ('352', 'Flint, MI'),
  ('353', 'Fort Worth #353, TX'),
  ('356', 'Rockwall, TX'),
  ('357', 'Cypress, CA'),
  ('358', 'Livermore, CA'),
  ('359', 'South Jordan, UT'),
  ('360', 'Sandy, UT'),
  ('363', 'Charlotte #363, NC');

-- Reuse the ownership placeholder and existing stores created by 0046.
INSERT INTO public.stores (brand_key, store_key, display_name, owner_franchisee_id, is_active, comp)
SELECT 'mooyah', candidate.store_key, candidate.display_name, owner.id, false, false
FROM mooyah_plum_sales_candidates candidate
CROSS JOIN public.franchisees owner
WHERE owner.name = 'Mooyah / Ownership Unconfirmed'
ON CONFLICT (brand_key, store_key) DO NOTHING;

INSERT INTO public.plum_ingestion_store_configs (brand_key, store_id, enabled)
SELECT store.brand_key, store.id, false
FROM public.stores store
JOIN mooyah_plum_sales_candidates candidate ON candidate.store_key = store.store_key
WHERE store.brand_key = 'mooyah'
ON CONFLICT (brand_key, store_id) DO NOTHING;

INSERT INTO public.plum_ingestion_configs (
  brand_key, enabled, schedule_time_local, schedule_timezone,
  dry_run_enabled, dry_run_times_local, primary_ingestion_time_local,
  refresh_ingestion_time_local, alert_recipients
)
VALUES (
  'mooyah', false, '01:00', 'America/Los_Angeles',
  false, ARRAY['17:00','20:00','23:00']::text[], '01:00',
  '03:00', ARRAY[]::text[]
)
ON CONFLICT (brand_key) DO NOTHING;

COMMIT;
