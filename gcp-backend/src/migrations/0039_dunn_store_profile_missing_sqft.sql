BEGIN;

-- Fill only missing address/square-footage values for Dunn stores that already
-- exist in the application roster. Values written as "N+" in the supplied
-- list are stored as the numeric lower bound because area_sqft is an integer.
-- Existing values and unrelated profile fields are never overwritten.
WITH supplied(store_key, address, area_sqft) AS (
  VALUES
    ('29', '2218 Bunker Lake Blvd NW, Andover, MN 55304', 1000),
    ('42', '5801 Egan Dr, Savage, MN 55378', 2400),
    ('47', '2671 Co Rd E East, White Bear Lake, MN 55110', 1000),
    ('110', '14775 Victor Hugo Blvd, Hugo, MN 55038', 2500),
    ('160', '2800 1st St S, Willmar, MN 56201', 1500),
    ('221', '14525 MN-7 Suite 130, Minnetonka, MN 55345', 1500),
    ('232', '16106 Pilot Knob Rd #110, Lakeville, MN 55044', 1500),
    ('239', '4907 Timber Pkwy S, Fargo, ND 58104', 1000),
    ('251', '808 Washington Ave SE, Minneapolis, MN 55455', 1500),
    ('252', '651 Nicollet Mall Suite 201, Minneapolis, MN 55402', 1000)
)
INSERT INTO public.store_site_profile (
  store_id,
  address,
  area_sqft,
  source_file,
  source_sheet,
  updated_by_user_id,
  updated_at
)
SELECT
  store.id,
  supplied.address,
  supplied.area_sqft,
  'Dunn store profile list provided 2026-09-04',
  'Store address and SqFt',
  (
    SELECT id
    FROM public.users
    WHERE lower(email) = 'alialtaraif@gmail.com'
      AND role = 'admin'
      AND is_active = true
    LIMIT 1
  ),
  now()
FROM supplied
INNER JOIN public.stores store
  ON store.brand_key = 'dunn_brothers'
 AND store.store_key = supplied.store_key
 AND store.is_active = true
ON CONFLICT (store_id) DO UPDATE SET
  address = COALESCE(store_site_profile.address, EXCLUDED.address),
  area_sqft = COALESCE(store_site_profile.area_sqft, EXCLUDED.area_sqft),
  updated_by_user_id = COALESCE(
    EXCLUDED.updated_by_user_id,
    store_site_profile.updated_by_user_id
  ),
  updated_at = now()
WHERE
  (store_site_profile.address IS NULL AND EXCLUDED.address IS NOT NULL)
  OR (store_site_profile.area_sqft IS NULL AND EXCLUDED.area_sqft IS NOT NULL);

COMMIT;
