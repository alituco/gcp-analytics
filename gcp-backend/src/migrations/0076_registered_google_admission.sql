BEGIN;

-- Existing registered accounts may use normal Google login before a provider
-- identity or historical-migration cohort exists. This projection deliberately
-- contains no issuer wildcard: the consuming PreSignUp handler must first pin
-- its exact pool, region and client. It exposes no credential or access grant.
CREATE OR REPLACE VIEW public.access_registered_google_admissions
WITH (security_barrier=true) AS
SELECT lower(btrim(u.email)) AS email,
  (count(*)=1 AND bool_and(u.is_active AND u.auth_policy IN ('legacy','cognito'))
    AND lower(btrim(u.email))<>'') AS eligible
FROM public.users u
GROUP BY lower(btrim(u.email));

REVOKE ALL ON public.access_registered_google_admissions FROM PUBLIC;
COMMENT ON VIEW public.access_registered_google_admissions IS
  'Nonsecret exact-email admission for existing active, unique local accounts. Consume only after exact trusted pool/client binding; callback still proves current Google mailbox ownership and preserves user identity/grants.';
COMMENT ON TABLE public.cognito_migration_accounts IS
  'Historical provenance enrolled by an operator or atomically established after authoritative Google proof for an existing account. Stable migration_id and completed/stale provenance are never overwritten; native migration remains independent of Google login.';

COMMIT;
