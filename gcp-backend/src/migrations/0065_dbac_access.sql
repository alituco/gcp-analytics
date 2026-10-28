BEGIN;

-- Keep the reporting boundary independent of revocable Shopify access.
-- Existing users remain standard; no account is enrolled by this migration.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS access_profile text NOT NULL DEFAULT 'standard'
    CHECK (access_profile IN ('standard', 'dbac_reporting'));

COMMENT ON COLUMN public.users.access_profile IS
  'Persistent non-admin reporting scope. Revoking a DBAC Shopify grant does not restore other restaurant modules.';

-- Intentionally empty on creation: restaurant roles, brands and franchisees
-- do not grant access to DBAC. Account linking/granting is a separate action.
CREATE TABLE IF NOT EXISTS public.dbac_access_grants (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  access_level text NOT NULL CHECK (access_level IN ('read', 'manage')),
  granted_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.dbac_access_grants IS
  'Explicit DBAC Shopify reporting access. Manage includes read; no role, brand, franchisee or email implies a grant.';

COMMIT;
