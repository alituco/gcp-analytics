BEGIN;

-- Plum roster labels support report filters. Access still uses Dashboard360 ownership.
CREATE TABLE IF NOT EXISTS public.mooyah_plum_franchisees (
  store_key text PRIMARY KEY CHECK (store_key ~ '^[1-9][0-9]*$'),
  groups jsonb NOT NULL CHECK (jsonb_typeof(groups) = 'array' AND jsonb_array_length(groups) > 0),
  observed_at timestamptz NOT NULL
);

-- Authenticated MOOYAH POS Dashboard roster observed on December 10, 2026.
-- Keep both Plum groups for the two location records using restaurant number 279.
INSERT INTO public.mooyah_plum_franchisees(store_key, groups, observed_at)
VALUES
  ('187', '[{"id": "552", "name": "Mooyah Irvine"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('204', '[{"id": "2", "name": "Corporate"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('257', '[{"id": "1152", "name": "Mozhgan Tadayon"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('279', '[{"id": "1402", "name": "Mike Kays"}, {"id": "1803", "name": "Michael Kays"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('285', '[{"id": "1452", "name": "Mooyah Utah"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('309', '[{"id": "302", "name": "Mooyah O''Fallon"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('313', '[{"id": "252", "name": "Mooyah Ocala"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('332', '[{"id": "1202", "name": "Marc Verderame"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('338', '[{"id": "452", "name": "Mooyah Charlotte"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('351', '[{"id": "2", "name": "Corporate"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('352', '[{"id": "852", "name": "Mooyah Flint"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('353', '[{"id": "2", "name": "Corporate"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('356', '[{"id": "2", "name": "Corporate"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('357', '[{"id": "202", "name": "Mooyah Cypress"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('358', '[{"id": "602", "name": "Mooyah Livermore"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('359', '[{"id": "402", "name": "Mooyah South Jordan"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('360', '[{"id": "152", "name": "Mooyah Sandy"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('362', '[{"id": "1452", "name": "Mooyah Utah"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00'),
  ('363', '[{"id": "1802", "name": "Parshwa Mehta"}]'::jsonb, TIMESTAMPTZ '2026-12-10 00:00:00+00')
ON CONFLICT (store_key) DO NOTHING;

COMMIT;
