BEGIN;

ALTER TABLE public.mooyah_plum_franchisees
  ADD COLUMN IF NOT EXISTS initial_comp_scorecard_week date;

-- Initialize the reviewed Plum roster from the MOOYAH weekly scorecard for
-- the week ending 2026-12-06. The marker preserves later Daily Reports edits
-- when migrations are replayed. Stores outside this roster are unaffected.
WITH scorecard(store_key, comp) AS (
  VALUES ('187', true), ('204', true), ('257', true), ('279', true),
         ('285', false), ('309', true), ('313', true), ('332', false),
         ('338', false), ('351', true), ('352', false), ('353', true),
         ('356', false), ('357', true), ('358', true), ('359', true),
         ('360', true), ('362', false), ('363', false)
), uninitialized AS (
  SELECT r.store_key, c.comp
  FROM public.mooyah_plum_franchisees r
  JOIN scorecard c USING (store_key)
  WHERE r.initial_comp_scorecard_week IS NULL
  ORDER BY r.store_key
  FOR UPDATE OF r
), seeded AS (
  UPDATE public.stores s
  SET comp = u.comp, updated_at = now()
  FROM uninitialized u
  WHERE s.brand_key = 'mooyah' AND s.store_key = u.store_key
  RETURNING s.store_key
)
UPDATE public.mooyah_plum_franchisees r
SET initial_comp_scorecard_week = DATE '2026-12-06'
FROM seeded s
WHERE r.store_key = s.store_key;

COMMIT;
