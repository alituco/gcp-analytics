BEGIN;

-- Catalog permission does not establish store ownership or access to sales.
CREATE TABLE IF NOT EXISTS recipe_catalog.access_grants (
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  granted_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, brand_key)
);

COMMIT;
