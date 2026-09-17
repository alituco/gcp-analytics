BEGIN;

-- Observed ezCater payment recipients, verified against sampled orders on 2026-09-17.
-- Historical payment activity does not establish current operating status or ownership.
INSERT INTO public.brands (brand_key, display_name, is_active)
VALUES ('mooyah', 'MOOYAH Burgers Fries & Shakes', false)
ON CONFLICT (brand_key) DO NOTHING;

INSERT INTO public.franchisees (name, is_active)
VALUES ('Mooyah / Ownership Unconfirmed', false)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.stores (brand_key, store_key, display_name, owner_franchisee_id, is_active, comp)
SELECT 'mooyah', source.store_key, source.display_name, owner.id, false, false
FROM (VALUES
  ('113', 'Flower Mound TX'),
  ('117', 'Knoxville'),
  ('119', 'Southlake TX'),
  ('120', 'Mansfield'),
  ('125', 'McKinney'),
  ('136', 'Burleson'),
  ('141', 'Denton'),
  ('151', 'Birmingham Colonnade'),
  ('152', 'Birmingham UAB'),
  ('160', 'Walnut Creek'),
  ('162', 'UCONN'),
  ('163', 'Newington'),
  ('170', 'Plano Parker'),
  ('172', 'Plano Ave K'),
  ('173', 'Matthews'),
  ('181', 'Sherman'),
  ('186', 'Fitchburg'),
  ('187', 'Irvine'),
  ('203', 'Rocklin'),
  ('204', 'Fort Worth (Alliance)'),
  ('217', 'Mooyah Burger Morgan Hill'),
  ('222', 'Middleburg Heights'),
  ('237', 'Gonzales'),
  ('238', 'Madison State'),
  ('252', 'El Paso'),
  ('257', 'Northborough'),
  ('272', 'Mansfield School St'),
  ('276', 'Hudson'),
  ('283', 'Sun Prairie'),
  ('285', 'Provo'),
  ('288', 'Blue Bell'),
  ('290', 'Guilford'),
  ('291', 'Sudbury'),
  ('296', 'Orlando SoDo'),
  ('300', 'Mableton'),
  ('302', 'Baton Rouge City Square'),
  ('303', 'Brentwood'),
  ('306', 'Monona'),
  ('308', 'Las Vegas'),
  ('309', 'O''Fallon, MO'),
  ('311', 'Upland'),
  ('318', 'Winter Park'),
  ('319', 'Frisco Main'),
  ('320', 'Colleyville'),
  ('321', 'Carlsbad'),
  ('323', 'Wylie'),
  ('330', 'Gallatin'),
  ('333', 'MOOYAH - Fairfield'),
  ('334', 'Boca Raton'),
  ('338', 'Charlotte, NC'),
  ('339', 'Madison West Towne'),
  ('340', 'Fontana'),
  ('351', 'Frisco - Hollyhock'),
  ('352', 'Flint, MI'),
  ('353', 'Fort Worth (Blue Mound)'),
  ('356', 'Rockwall TX'),
  ('357', 'Cypress, CA'),
  ('358', 'Livermore'),
  ('359', 'South Jordan'),
  ('360', 'Sandy, UT')
) AS source(store_key, display_name)
CROSS JOIN public.franchisees owner
WHERE owner.name = 'Mooyah / Ownership Unconfirmed'
ON CONFLICT (brand_key, store_key) DO NOTHING;

INSERT INTO public.ezcater_portal_settings (account_key, enabled, email_enabled, email_recipients)
VALUES ('mooyah', false, false, ARRAY[]::text[])
ON CONFLICT (account_key) DO NOTHING;

COMMIT;
