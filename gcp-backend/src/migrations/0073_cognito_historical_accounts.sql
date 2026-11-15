BEGIN;

-- Enrollment is an explicit, finite snapshot of approved historical accounts.
-- Google linking and native password migration have independent completion:
-- a Google login must not make the user's old password impossible to migrate.
CREATE TABLE IF NOT EXISTS public.cognito_migration_accounts (
  migration_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email <> ''),
  password_hash_fingerprint text CHECK (password_hash_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  native_completed_at timestamptz,
  UNIQUE (user_id, issuer)
);

-- The trigger role receives SELECT on this view only, never users or the
-- enrollment table. The view owner's permissions evaluate the joins. No extra
-- bcrypt copy is stored. Changes to an approved email/hash invalidate enrollment.
CREATE OR REPLACE VIEW public.cognito_migration_credentials
WITH (security_barrier = true) AS
SELECT c.migration_id, c.issuer, c.email, u.password_hash
FROM public.cognito_migration_accounts c
JOIN public.users u ON u.id = c.user_id
WHERE u.is_active = true
  AND lower(btrim(u.email)) = c.email
  AND c.native_completed_at IS NULL
  AND c.password_hash_fingerprint IS NOT NULL
  AND c.password_hash_fingerprint = encode(sha256(convert_to(u.password_hash, 'UTF8')), 'hex')
  AND (SELECT count(*) FROM public.users other_user
       WHERE lower(btrim(other_user.email)) = c.email) = 1
  AND NOT EXISTS (
    SELECT 1 FROM public.user_auth_identities identity
    WHERE identity.user_id = c.user_id AND identity.issuer = c.issuer
      AND identity.provider = 'cognito'
  );

REVOKE ALL ON public.cognito_migration_accounts FROM PUBLIC;
REVOKE ALL ON public.cognito_migration_credentials FROM PUBLIC;

COMMENT ON TABLE public.cognito_migration_accounts IS
  'Operator-enrolled historical accounts. Stable migration_id is the read-only Cognito provenance claim; native completion is independent of Google account linking. No new application users are created by login.';
COMMENT ON VIEW public.cognito_migration_credentials IS
  'Restricted UserMigration Lambda input. Only active, unambiguous, unchanged, pending historical credentials are exposed. Grant SELECT to the dedicated trigger role only.';

COMMIT;
