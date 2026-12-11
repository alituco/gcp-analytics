-- Invitation/provider enrollment is additive and disabled until its pool-level
-- admission trigger and signing keys have been verified in isolation.
BEGIN;
ALTER TABLE public.access_invitations
  ADD COLUMN IF NOT EXISTS target_kind text NOT NULL DEFAULT 'organization' CHECK (target_kind IN ('organization','staff')),
  ADD COLUMN IF NOT EXISTS staff_profile_kind text,
  ADD COLUMN IF NOT EXISTS staff_brand_mode text,
  ADD COLUMN IF NOT EXISTS staff_brand_keys text[],
  ADD COLUMN IF NOT EXISTS staff_module_grants jsonb,
  ADD COLUMN IF NOT EXISTS staff_dbac_access text;
ALTER TABLE public.access_invitations ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE public.access_invitations ALTER COLUMN target_role DROP NOT NULL;
ALTER TABLE public.access_invitations ADD CONSTRAINT access_invitation_target_check CHECK (
  (target_kind='organization' AND organization_id IS NOT NULL AND target_role IS NOT NULL
    AND staff_profile_kind IS NULL AND staff_brand_mode IS NULL AND staff_brand_keys IS NULL AND staff_module_grants IS NULL AND staff_dbac_access IS NULL)
  OR (target_kind='staff' AND organization_id IS NULL AND target_role IS NULL AND issuer_context_kind='platform' AND issuer_organization_id IS NULL
    AND staff_profile_kind IN ('corporate_viewer','custom_staff') AND staff_brand_mode IN ('all','selected')
    AND staff_profile_kind IS NOT NULL AND staff_brand_mode IS NOT NULL AND staff_brand_keys IS NOT NULL
    AND staff_module_grants IS NOT NULL AND jsonb_typeof(staff_module_grants)='array'
    AND (staff_dbac_access IS NULL OR staff_dbac_access IN ('read','manage')))
);
CREATE OR REPLACE FUNCTION public.access_v2_invitation_proposal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.email,OLD.token_hash,OLD.target_kind,OLD.organization_id,OLD.target_role,OLD.issuer_user_id,OLD.issuer_context_kind,
      OLD.issuer_organization_id,OLD.issuer_revision,OLD.store_mode,OLD.module_mode,OLD.staff_profile_kind,OLD.staff_brand_mode,
      OLD.staff_brand_keys,OLD.staff_module_grants,OLD.staff_dbac_access,OLD.expires_at)
    IS DISTINCT FROM
     (NEW.email,NEW.token_hash,NEW.target_kind,NEW.organization_id,NEW.target_role,NEW.issuer_user_id,NEW.issuer_context_kind,
      NEW.issuer_organization_id,NEW.issuer_revision,NEW.store_mode,NEW.module_mode,NEW.staff_profile_kind,NEW.staff_brand_mode,
      NEW.staff_brand_keys,NEW.staff_module_grants,NEW.staff_dbac_access,NEW.expires_at) THEN
    RAISE EXCEPTION 'Invitation proposals require a new invitation to change' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_v2_invitation_proposal_immutable BEFORE UPDATE ON public.access_invitations
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_invitation_proposal_immutable();
CREATE OR REPLACE FUNCTION public.access_v2_acceptance_fence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account_active boolean; account_email text; account_version smallint;
BEGIN
  SELECT is_active,lower(btrim(email)),authorization_version INTO account_active,account_email,account_version
    FROM public.users WHERE id=NEW.consumed_by FOR UPDATE;
  IF account_active IS DISTINCT FROM true OR account_email IS DISTINCT FROM NEW.email OR account_version IS DISTINCT FROM 2
    OR NOT EXISTS (SELECT 1 FROM public.authorization_rollout_state WHERE user_id=NEW.consumed_by AND state='v2_enforced')
    OR (SELECT count(*) FROM public.users WHERE lower(btrim(email))=NEW.email)<>1
    OR (NEW.target_kind='organization' AND NOT EXISTS (SELECT 1 FROM public.access_organizations WHERE id=NEW.organization_id AND is_active)) THEN
    RAISE EXCEPTION 'Invitation acceptance requires an active, unambiguous, enforced account and target' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE public.access_onboarding_transactions
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS bound_user_id bigint REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS bound_session_id uuid,
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5);
UPDATE public.access_onboarding_transactions t SET email=i.email
FROM public.access_invitations i WHERE t.invitation_id=i.id AND t.email IS NULL;
ALTER TABLE public.access_onboarding_transactions ALTER COLUMN email SET NOT NULL;
ALTER TABLE public.access_onboarding_transactions ALTER COLUMN invitation_id DROP NOT NULL;
ALTER TABLE public.access_onboarding_transactions DROP CONSTRAINT IF EXISTS access_onboarding_transactions_status_check;
ALTER TABLE public.access_onboarding_transactions ADD CONSTRAINT access_onboarding_transactions_status_check
  CHECK (status IN ('pending','provider_created','verified','consumed','cancelled','reconciliation_required'));
ALTER TABLE public.access_onboarding_transactions ADD CONSTRAINT access_onboarding_email_check
  CHECK (email=lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$');
ALTER TABLE public.access_onboarding_transactions ADD CONSTRAINT access_onboarding_binding_check CHECK (
  (purpose='native_link' AND invitation_id IS NULL AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL)
  OR (purpose IN ('native_signup','google_login') AND invitation_id IS NOT NULL AND bound_user_id IS NULL AND bound_session_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS access_native_enrollment_reservation ON public.access_onboarding_transactions(issuer,client_id,email)
  WHERE provider='cognito' AND status IN ('pending','provider_created','verified','reconciliation_required');
CREATE INDEX IF NOT EXISTS access_onboarding_admission_lookup ON public.access_onboarding_transactions(issuer,email,expires_at);
ALTER TABLE public.auth_transactions ADD COLUMN IF NOT EXISTS onboarding_id uuid REFERENCES public.access_onboarding_transactions(id) ON DELETE RESTRICT;
ALTER TABLE public.auth_native_transactions ADD COLUMN IF NOT EXISTS onboarding_id uuid REFERENCES public.access_onboarding_transactions(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.access_v2_enrollment_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('consumed','cancelled','reconciliation_required')
    OR (OLD.invitation_id,OLD.browser_binding_hash,OLD.issuer,OLD.client_id,OLD.email,OLD.purpose,OLD.provider,
        OLD.bound_user_id,OLD.bound_session_id,OLD.created_at,OLD.expires_at)
      IS DISTINCT FROM
       (NEW.invitation_id,NEW.browser_binding_hash,NEW.issuer,NEW.client_id,NEW.email,NEW.purpose,NEW.provider,
        NEW.bound_user_id,NEW.bound_session_id,NEW.created_at,NEW.expires_at)
    OR (OLD.provider_subject IS NOT NULL AND OLD.provider_subject IS DISTINCT FROM NEW.provider_subject)
    OR NEW.attempts < OLD.attempts
    OR (OLD.verified_at IS NOT NULL AND OLD.verified_at IS DISTINCT FROM NEW.verified_at)
    OR (OLD.status='provider_created' AND NEW.status NOT IN ('provider_created','verified','cancelled','reconciliation_required'))
    OR (OLD.status='verified' AND NEW.status NOT IN ('verified','consumed','cancelled','reconciliation_required'))
    OR (OLD.status='pending' AND NEW.status='consumed') THEN
    RAISE EXCEPTION 'Invalid enrollment transition' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_v2_enrollment_transition BEFORE UPDATE ON public.access_onboarding_transactions
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_enrollment_transition();

-- This projection intentionally includes disabled/reserved/ambiguous accounts
-- when deciding eligibility. The historical credential view cannot serve this
-- purpose, because it deliberately omits those rows. No password/hash/token is
-- exposed by either admission view.
CREATE OR REPLACE VIEW public.access_pending_invitation_admissions WITH (security_barrier=true) AS
SELECT i.id,i.email,i.organization_id,i.expires_at
FROM public.access_invitations i
LEFT JOIN public.access_organizations o ON o.id=i.organization_id
JOIN public.users actor ON actor.id=i.issuer_user_id AND actor.is_active AND actor.authorization_version=2
JOIN public.authorization_rollout_state r ON r.user_id=actor.id AND r.state='v2_enforced'
WHERE i.status='pending' AND i.expires_at>clock_timestamp()
  AND ((i.target_kind='organization' AND o.is_active) OR (i.target_kind='staff' AND i.issuer_context_kind='platform'))
  AND ((i.issuer_context_kind='platform' AND EXISTS (
    SELECT 1 FROM public.platform_admin_assignments p WHERE p.user_id=actor.id AND p.is_active AND p.revision=i.issuer_revision))
  OR (i.issuer_context_kind='organization' AND i.issuer_organization_id=i.organization_id AND EXISTS (
    SELECT 1 FROM public.organization_memberships m WHERE m.user_id=actor.id AND m.organization_id=i.organization_id
      AND m.status='active' AND m.revision=i.issuer_revision AND ((m.role='owner' AND i.target_role IN ('admin','viewer')) OR (m.role='admin' AND i.target_role='viewer')))))
  AND NOT EXISTS (
    SELECT 1 FROM public.invitation_module_selections s WHERE s.invitation_id=i.id AND NOT EXISTS (
      SELECT 1 FROM public.organization_module_approvals a WHERE a.organization_id=i.organization_id AND a.module_id=s.module_id AND a.enabled))
  AND NOT EXISTS (
    SELECT 1 FROM public.invitation_store_selections s WHERE s.invitation_id=i.id AND NOT EXISTS (
      SELECT 1 FROM public.store_ownership_periods p WHERE p.organization_id=i.organization_id AND p.store_id=s.store_id
        AND (p.is_current OR (p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL))));

CREATE OR REPLACE VIEW public.access_signup_admissions WITH (security_barrier=true) AS
SELECT t.id AS enrollment_id,t.issuer,t.client_id,t.email,t.purpose,t.status,t.expires_at,
  (t.status='pending' AND t.expires_at>clock_timestamp() AND t.attempts<5 AND t.provider='cognito' AND
    ((t.purpose='native_signup' AND EXISTS (SELECT 1 FROM public.access_pending_invitation_admissions i WHERE i.id=t.invitation_id AND i.email=t.email)
      AND NOT EXISTS (SELECT 1 FROM public.users u WHERE lower(btrim(u.email))=t.email))
    OR (t.purpose='native_link' AND EXISTS (
      SELECT 1 FROM public.users u
      JOIN public.authorization_rollout_state r ON r.user_id=u.id AND r.state='v2_enforced'
      JOIN public.auth_sessions s ON s.id=t.bound_session_id AND s.user_id=u.id
      JOIN public.user_auth_identities g ON g.id=s.identity_id AND g.user_id=u.id AND g.provider='google' AND g.issuer=t.issuer
      WHERE u.id=t.bound_user_id AND lower(btrim(u.email))=t.email AND u.is_active AND u.auth_policy='cognito'
        AND u.authorization_version=2 AND u.password_hash IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        AND (SELECT count(*) FROM public.users other WHERE lower(btrim(other.email))=t.email)=1
        AND NOT EXISTS (SELECT 1 FROM public.cognito_migration_accounts c WHERE c.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM public.user_auth_identities n WHERE n.user_id=u.id AND n.provider='cognito' AND n.issuer=t.issuer))))) AS eligible
FROM public.access_onboarding_transactions t;

CREATE OR REPLACE VIEW public.access_google_admissions WITH (security_barrier=true) AS
WITH candidates AS (
  SELECT i.issuer,lower(btrim(u.email)) AS email FROM public.users u JOIN public.user_auth_identities i ON i.user_id=u.id
  UNION SELECT c.issuer,lower(btrim(u.email)) FROM public.users u JOIN public.cognito_migration_accounts c ON c.user_id=u.id
  UNION SELECT t.issuer,t.email FROM public.access_onboarding_transactions t WHERE t.purpose='google_login'
)
SELECT c.issuer,c.email,
  ((SELECT count(*) FROM public.users u WHERE lower(btrim(u.email))=c.email)<=1
    AND NOT EXISTS (SELECT 1 FROM public.users u WHERE lower(btrim(u.email))=c.email AND NOT u.is_active)
    AND (EXISTS (SELECT 1 FROM public.users u WHERE lower(btrim(u.email))=c.email AND u.is_active AND (
      (u.auth_policy='cognito' AND EXISTS (SELECT 1 FROM public.user_auth_identities i WHERE i.user_id=u.id AND i.issuer=c.issuer))
      OR EXISTS (SELECT 1 FROM public.cognito_migration_accounts m WHERE m.user_id=u.id AND m.issuer=c.issuer AND m.email=c.email)))
    OR EXISTS (SELECT 1 FROM public.access_onboarding_transactions t JOIN public.access_pending_invitation_admissions i ON i.id=t.invitation_id AND i.email=t.email
      WHERE t.issuer=c.issuer AND t.email=c.email AND t.purpose='google_login' AND t.provider='google'
        AND t.status='pending' AND t.expires_at>clock_timestamp()))) AS eligible
FROM candidates c;
REVOKE ALL ON public.access_pending_invitation_admissions,public.access_signup_admissions,public.access_google_admissions FROM PUBLIC;
COMMENT ON VIEW public.access_signup_admissions IS 'Admission only: proof-bound nonhistorical native enrollment. Contains no password/token. No application membership is created by signup.';
COMMENT ON VIEW public.access_google_admissions IS 'Admission only: exact issuer/email must remain active, unambiguous and approved. Application callback still requires provider mailbox proof and bound onboarding state.';
COMMIT;
