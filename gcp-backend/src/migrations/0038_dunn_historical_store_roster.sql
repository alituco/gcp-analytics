BEGIN;

-- QU history contains seven numbered stores that closed before the current
-- store roster was assembled. Keep them explicit and inactive so historical
-- checks remain store-authorized without leaking them into current reports.
INSERT INTO public.franchisees (name, is_active)
VALUES ('Dunn Brothers Historical / Unassigned', false)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.stores (
  brand_key,
  store_key,
  display_name,
  owner_franchisee_id,
  is_active,
  comp
)
SELECT
  'dunn_brothers',
  source.store_key,
  source.display_name,
  historical_owner.id,
  false,
  false
FROM (
  VALUES
    ('2', 'Hennepin Ave'),
    ('65', 'Addison'),
    ('71', 'Rochester North'),
    ('92', 'Rochester South'),
    ('177', 'Friendswood'),
    ('225', 'Devils Lake'),
    ('241', 'Waukee')
) AS source(store_key, display_name)
CROSS JOIN public.franchisees historical_owner
WHERE historical_owner.name = 'Dunn Brothers Historical / Unassigned'
ON CONFLICT (brand_key, store_key) DO NOTHING;

-- These are the existing system-wide Dunn account groups. Grants remain
-- explicit: ordinary franchisees must not gain access to historical stores
-- they never owned. Existing inactive #208 and #248 are included too.
INSERT INTO public.franchisee_store_access (
  franchisee_id,
  store_id,
  access_role
)
SELECT
  franchisee.id,
  store.id,
  'viewer'
FROM public.franchisees franchisee
CROSS JOIN public.stores store
WHERE franchisee.name IN (
    'gcp',
    'GCP Multi-Brand Viewer - jgregory',
    'GCP Dunn Viewers'
  )
  AND store.brand_key = 'dunn_brothers'
  AND store.store_key IN (
    '2',
    '65',
    '71',
    '92',
    '177',
    '208',
    '225',
    '241',
    '248'
  )
ON CONFLICT (franchisee_id, store_id) DO NOTHING;

COMMIT;

