BEGIN;

-- Additive foundation only. No user, organization, store or module is enrolled.
-- Keep a sentinel on users: a missing rollout row/table must never make a v2
-- account eligible for the legacy authorization path.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS authorization_version smallint
  NOT NULL DEFAULT 1 CHECK (authorization_version IN (1, 2));
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS access_revision bigint
  NOT NULL DEFAULT 1 CHECK (access_revision > 0);

CREATE OR REPLACE FUNCTION public.access_v2_user_fence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.authorization_version = 2 AND NEW.authorization_version <> 2 THEN
    RAISE EXCEPTION 'Authorization enforcement cannot be downgraded' USING ERRCODE = '23514';
  END IF;
  NEW.access_revision := OLD.access_revision + 1;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_v2_user_fence
BEFORE UPDATE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.access_v2_user_fence();

CREATE TABLE IF NOT EXISTS public.authorization_rollout_state (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'legacy' CHECK (state IN ('legacy', 'v2_enforced', 'blocked')),
  enforced_at timestamptz,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'legacy') = (enforced_at IS NULL))
);
CREATE OR REPLACE FUNCTION public.access_v2_rollout_fence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE account_version smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'legacy' THEN
      RAISE EXCEPTION 'An enforced authorization record cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.user_id <> OLD.user_id THEN
    RAISE EXCEPTION 'Authorization identity is immutable' USING ERRCODE = '23514';
  END IF;
  SELECT authorization_version INTO account_version FROM public.users WHERE id = NEW.user_id FOR UPDATE;
  IF NEW.state = 'legacy' THEN
    IF account_version = 2 OR (TG_OP = 'UPDATE' AND OLD.enforced_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Authorization enforcement cannot be downgraded' USING ERRCODE = '23514';
    END IF;
    NEW.enforced_at := NULL;
  ELSE
    NEW.enforced_at := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.enforced_at, clock_timestamp()) ELSE clock_timestamp() END;
    UPDATE public.users SET authorization_version = 2 WHERE id = NEW.user_id AND authorization_version <> 2;
  END IF;
  IF TG_OP = 'UPDATE' THEN NEW.revision := OLD.revision + 1; END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_v2_rollout_fence
BEFORE INSERT OR UPDATE OR DELETE ON public.authorization_rollout_state
FOR EACH ROW EXECUTE FUNCTION public.access_v2_rollout_fence();

CREATE TABLE IF NOT EXISTS public.access_organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  legacy_franchisee_id bigint UNIQUE REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES public.access_organizations(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'viewer')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  store_mode text NOT NULL DEFAULT 'selected' CHECK (store_mode IN ('selected', 'all_eligible')),
  module_mode text NOT NULL DEFAULT 'selected' CHECK (module_mode IN ('selected', 'all_approved')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, organization_id),
  CHECK (role = 'viewer' OR (store_mode = 'all_eligible' AND module_mode = 'all_approved'))
);
CREATE INDEX IF NOT EXISTS organization_memberships_organization_idx ON public.organization_memberships(organization_id);
CREATE TABLE IF NOT EXISTS public.membership_store_selections (
  membership_id uuid NOT NULL REFERENCES public.organization_memberships(id) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  PRIMARY KEY (membership_id, store_id)
);
CREATE TABLE IF NOT EXISTS public.membership_module_selections (
  membership_id uuid NOT NULL REFERENCES public.organization_memberships(id) ON DELETE RESTRICT,
  module_id text NOT NULL CHECK (module_id IN ('daily-sales', 'weekly-sales', 'hourly-sales', 'dunn-hot-cold-analysis')),
  PRIMARY KEY (membership_id, module_id)
);
CREATE TABLE IF NOT EXISTS public.organization_module_approvals (
  organization_id uuid NOT NULL REFERENCES public.access_organizations(id) ON DELETE RESTRICT,
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  module_id text NOT NULL CHECK (module_id IN ('daily-sales', 'weekly-sales', 'hourly-sales', 'dunn-hot-cold-analysis')),
  enabled boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, brand_key, module_id),
  CHECK (module_id <> 'dunn-hot-cold-analysis' OR brand_key = 'dunn_brothers')
);

CREATE TABLE IF NOT EXISTS public.staff_access_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  profile_kind text NOT NULL CHECK (profile_kind IN ('corporate_viewer', 'custom_staff')),
  brand_mode text NOT NULL DEFAULT 'selected' CHECK (brand_mode IN ('all', 'selected')),
  is_active boolean NOT NULL DEFAULT true,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.staff_brand_selections (
  profile_id uuid NOT NULL REFERENCES public.staff_access_profiles(id) ON DELETE RESTRICT,
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  PRIMARY KEY (profile_id, brand_key)
);
CREATE TABLE IF NOT EXISTS public.staff_module_grants (
  profile_id uuid NOT NULL REFERENCES public.staff_access_profiles(id) ON DELETE RESTRICT,
  module_id text NOT NULL CHECK (module_id ~ '^[a-z][a-z0-9-]{0,79}$' AND module_id <> 'dbac-sales'),
  action text NOT NULL CHECK (action IN ('read', 'export')),
  PRIMARY KEY (profile_id, module_id, action)
);
CREATE TABLE IF NOT EXISTS public.platform_admin_assignments (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.store_access_revisions (
  store_id bigint PRIMARY KEY REFERENCES public.stores(id) ON DELETE RESTRICT,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.store_ownership_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id bigint NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES public.access_organizations(id) ON DELETE RESTRICT,
  start_business_date date,
  end_business_date date,
  is_current boolean NOT NULL DEFAULT false,
  evidence text NOT NULL CHECK (btrim(evidence) <> ''),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (is_current = (end_business_date IS NULL)),
  CHECK (start_business_date IS NULL OR isfinite(start_business_date)),
  CHECK (end_business_date IS NULL OR isfinite(end_business_date)),
  CHECK (start_business_date IS NULL OR end_business_date IS NULL OR start_business_date < end_business_date),
  -- Native range operators avoid requiring the btree_gist extension. The first
  -- range is exactly one stable store ID; the second is its verified dates.
  EXCLUDE USING gist (int8range(store_id, store_id, '[]') WITH &&,
    daterange(start_business_date, end_business_date, '[)') WITH &&)
    WHERE (start_business_date IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS store_ownership_single_current_idx
  ON public.store_ownership_periods(store_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS store_ownership_organization_idx ON public.store_ownership_periods(organization_id, store_id);

CREATE TABLE IF NOT EXISTS public.access_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.access_organizations(id) ON DELETE RESTRICT,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email <> ''),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  issuer_user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  issuer_context_kind text NOT NULL CHECK (issuer_context_kind IN ('platform', 'organization')),
  issuer_organization_id uuid REFERENCES public.access_organizations(id) ON DELETE RESTRICT,
  issuer_revision bigint NOT NULL CHECK (issuer_revision > 0),
  target_role text NOT NULL CHECK (target_role IN ('owner', 'admin', 'viewer')),
  store_mode text NOT NULL DEFAULT 'selected' CHECK (store_mode IN ('selected', 'all_eligible')),
  module_mode text NOT NULL DEFAULT 'selected' CHECK (module_mode IN ('selected', 'all_approved')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_by bigint REFERENCES public.users(id) ON DELETE RESTRICT,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK ((status = 'accepted') = (consumed_at IS NOT NULL AND consumed_by IS NOT NULL)),
  CHECK ((consumed_at IS NULL) = (consumed_by IS NULL)),
  CHECK ((issuer_context_kind = 'platform' AND issuer_organization_id IS NULL) OR
    (issuer_context_kind = 'organization' AND issuer_organization_id IS NOT NULL AND issuer_organization_id = organization_id)),
  CHECK (target_role <> 'owner' OR issuer_context_kind = 'platform'),
  CHECK (target_role = 'viewer' OR (store_mode = 'all_eligible' AND module_mode = 'all_approved'))
);
CREATE INDEX IF NOT EXISTS access_invitations_email_idx ON public.access_invitations(email, organization_id);
CREATE TABLE IF NOT EXISTS public.invitation_store_selections (
  invitation_id uuid NOT NULL REFERENCES public.access_invitations(id) ON DELETE RESTRICT,
  store_id bigint NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  PRIMARY KEY (invitation_id, store_id)
);
CREATE TABLE IF NOT EXISTS public.invitation_module_selections (
  invitation_id uuid NOT NULL REFERENCES public.access_invitations(id) ON DELETE RESTRICT,
  module_id text NOT NULL CHECK (module_id IN ('daily-sales', 'weekly-sales', 'hourly-sales', 'dunn-hot-cold-analysis')),
  PRIMARY KEY (invitation_id, module_id)
);
CREATE TABLE IF NOT EXISTS public.access_onboarding_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL REFERENCES public.access_invitations(id) ON DELETE RESTRICT,
  browser_binding_hash text NOT NULL CHECK (browser_binding_hash ~ '^[a-f0-9]{64}$'),
  issuer text NOT NULL CHECK (btrim(issuer) <> ''),
  client_id text NOT NULL CHECK (btrim(client_id) <> ''),
  purpose text NOT NULL CHECK (purpose IN ('native_signup', 'google_login', 'native_link')),
  provider text NOT NULL CHECK (provider IN ('cognito', 'google')),
  provider_subject text CHECK (btrim(provider_subject) <> ''),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'provider_created', 'verified', 'consumed', 'cancelled')),
  verified_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (status NOT IN ('provider_created', 'verified', 'consumed') OR provider_subject IS NOT NULL),
  CHECK (status NOT IN ('verified', 'consumed') OR verified_at IS NOT NULL),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL)),
  CHECK ((purpose = 'google_login') = (provider = 'google'))
);
CREATE INDEX IF NOT EXISTS access_onboarding_invitation_idx ON public.access_onboarding_transactions(invitation_id);
CREATE TABLE IF NOT EXISTS public.access_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id bigint REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_context_kind text NOT NULL CHECK (actor_context_kind IN ('platform', 'staff', 'organization', 'system')),
  actor_context_id text,
  action text NOT NULL CHECK (btrim(action) <> ''),
  target_type text NOT NULL CHECK (btrim(target_type) <> ''),
  target_id text NOT NULL CHECK (btrim(target_id) <> ''),
  previous_revision bigint CHECK (previous_revision > 0),
  resulting_revision bigint CHECK (resulting_revision > 0),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (details::text !~* '"(password|password_hash|token|token_hash|client_secret|access_token|refresh_token|id_token|cookie|authorization)"[[:space:]]*:')
);

CREATE OR REPLACE FUNCTION public.access_v2_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE field text;
BEGIN
  FOREACH field IN ARRAY ARRAY['id', 'user_id', 'store_id', 'organization_id'] LOOP
    IF to_jsonb(OLD) ? field AND (to_jsonb(OLD) -> field) IS DISTINCT FROM (to_jsonb(NEW) -> field) THEN
      RAISE EXCEPTION 'Access identity keys are immutable' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF TG_TABLE_NAME = 'access_organizations' AND to_jsonb(OLD) ->> 'legacy_franchisee_id' IS NOT NULL
    AND (to_jsonb(NEW) -> 'legacy_franchisee_id') IS DISTINCT FROM (to_jsonb(OLD) -> 'legacy_franchisee_id') THEN
    RAISE EXCEPTION 'The legacy organization link is immutable once assigned' USING ERRCODE = '23514';
  END IF;
  NEW.revision := OLD.revision + 1;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['access_organizations', 'organization_memberships', 'organization_module_approvals',
    'staff_access_profiles', 'platform_admin_assignments', 'store_access_revisions', 'store_ownership_periods',
    'access_invitations', 'access_onboarding_transactions'] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER access_v2_revision BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.access_v2_revision()', name);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.access_v2_selection_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE old_id uuid; new_id uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_id := (to_jsonb(OLD) ->> TG_ARGV[1])::uuid; END IF;
  IF TG_OP <> 'DELETE' THEN new_id := (to_jsonb(NEW) ->> TG_ARGV[1])::uuid; END IF;
  EXECUTE format('UPDATE public.%I SET revision = revision + 1 WHERE id = $1 OR id = $2', TG_ARGV[0]) USING old_id, new_id;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER access_v2_membership_store_revision AFTER INSERT OR UPDATE OR DELETE ON public.membership_store_selections
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('organization_memberships', 'membership_id');
CREATE OR REPLACE TRIGGER access_v2_membership_module_revision AFTER INSERT OR UPDATE OR DELETE ON public.membership_module_selections
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('organization_memberships', 'membership_id');
CREATE OR REPLACE TRIGGER access_v2_org_module_revision AFTER INSERT OR UPDATE OR DELETE ON public.organization_module_approvals
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('access_organizations', 'organization_id');
CREATE OR REPLACE TRIGGER access_v2_staff_brand_revision AFTER INSERT OR UPDATE OR DELETE ON public.staff_brand_selections
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('staff_access_profiles', 'profile_id');
CREATE OR REPLACE TRIGGER access_v2_staff_module_revision AFTER INSERT OR UPDATE OR DELETE ON public.staff_module_grants
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('staff_access_profiles', 'profile_id');
CREATE OR REPLACE TRIGGER access_v2_invitation_store_revision AFTER INSERT OR UPDATE OR DELETE ON public.invitation_store_selections
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('access_invitations', 'invitation_id');
CREATE OR REPLACE TRIGGER access_v2_invitation_module_revision AFTER INSERT OR UPDATE OR DELETE ON public.invitation_module_selections
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_selection_revision('access_invitations', 'invitation_id');

CREATE OR REPLACE FUNCTION public.access_v2_ownership_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE affected_store bigint;
BEGIN
  FOR affected_store IN SELECT DISTINCT value FROM unnest(ARRAY[
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.store_id END,
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.store_id END]) value WHERE value IS NOT NULL LOOP
    INSERT INTO public.store_access_revisions(store_id) VALUES (affected_store)
    ON CONFLICT (store_id) DO UPDATE SET revision = public.store_access_revisions.revision + 1;
  END LOOP;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER access_v2_ownership_revision AFTER INSERT OR UPDATE OR DELETE ON public.store_ownership_periods
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_ownership_revision();

CREATE OR REPLACE FUNCTION public.access_v2_ownership_pointer() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE affected_store bigint; current_legacy_owner bigint; actual_legacy_owner bigint; has_current boolean;
BEGIN
  affected_store := CASE WHEN TG_TABLE_NAME = 'stores' THEN (to_jsonb(NEW) ->> 'id')::bigint
    ELSE COALESCE(to_jsonb(NEW) ->> 'store_id', to_jsonb(OLD) ->> 'store_id')::bigint END;
  SELECT o.legacy_franchisee_id INTO current_legacy_owner
  FROM public.store_ownership_periods p JOIN public.access_organizations o ON o.id = p.organization_id
  WHERE p.store_id = affected_store AND p.is_current;
  has_current := FOUND;
  SELECT owner_franchisee_id INTO actual_legacy_owner FROM public.stores WHERE id = affected_store;
  IF has_current AND (current_legacy_owner IS NULL OR current_legacy_owner IS DISTINCT FROM actual_legacy_owner) THEN
    RAISE EXCEPTION 'Current ownership and compatibility owner must agree' USING ERRCODE = '23514';
  END IF;
  IF NOT has_current AND TG_TABLE_NAME = 'stores' AND TG_OP = 'UPDATE'
    AND (to_jsonb(OLD) -> 'owner_franchisee_id') IS DISTINCT FROM (to_jsonb(NEW) -> 'owner_franchisee_id')
    AND EXISTS (SELECT 1 FROM public.store_access_revisions WHERE store_id = affected_store) THEN
    RAISE EXCEPTION 'Tracked ownership must change through the ownership ledger' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS access_v2_ownership_pointer_store ON public.stores;
CREATE CONSTRAINT TRIGGER access_v2_ownership_pointer_store AFTER UPDATE ON public.stores
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.access_v2_ownership_pointer();
DROP TRIGGER IF EXISTS access_v2_ownership_pointer_period ON public.store_ownership_periods;
CREATE CONSTRAINT TRIGGER access_v2_ownership_pointer_period AFTER INSERT OR UPDATE OR DELETE ON public.store_ownership_periods
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.access_v2_ownership_pointer();

CREATE OR REPLACE FUNCTION public.access_v2_terminal_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
    (TG_TABLE_NAME = 'access_invitations' AND OLD.status <> 'pending') OR
    (TG_TABLE_NAME = 'access_onboarding_transactions' AND OLD.status IN ('consumed', 'cancelled')) THEN
    RAISE EXCEPTION 'Terminal access state cannot be rewritten or deleted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_v2_invitation_terminal BEFORE UPDATE OR DELETE ON public.access_invitations
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_terminal_state();
CREATE OR REPLACE TRIGGER access_v2_onboarding_terminal BEFORE UPDATE OR DELETE ON public.access_onboarding_transactions
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_terminal_state();

-- Acceptance cannot commit before its account-wide fence, or revive an inactive
-- account. This is only a consistency guard: the application must additionally
-- prove the provider identity and recheck inviter authority and grant ceilings.
CREATE OR REPLACE FUNCTION public.access_v2_acceptance_fence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE account_active boolean; account_email text; account_version smallint; organization_active boolean;
BEGIN
  SELECT is_active, lower(btrim(email)), authorization_version
  INTO account_active, account_email, account_version FROM public.users WHERE id = NEW.consumed_by FOR UPDATE;
  SELECT is_active INTO organization_active FROM public.access_organizations WHERE id = NEW.organization_id FOR UPDATE;
  IF account_active IS DISTINCT FROM true OR organization_active IS DISTINCT FROM true
    OR account_email IS DISTINCT FROM NEW.email OR account_version IS DISTINCT FROM 2
    OR NOT EXISTS (SELECT 1 FROM public.authorization_rollout_state WHERE user_id = NEW.consumed_by AND state = 'v2_enforced')
    OR (SELECT count(*) FROM public.users WHERE lower(btrim(email)) = NEW.email) <> 1 THEN
    RAISE EXCEPTION 'Invitation acceptance requires an active, unambiguous, enforced account and organization' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS access_v2_acceptance_fence ON public.access_invitations;
CREATE CONSTRAINT TRIGGER access_v2_acceptance_fence AFTER INSERT OR UPDATE ON public.access_invitations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'accepted')
  EXECUTE FUNCTION public.access_v2_acceptance_fence();

CREATE OR REPLACE FUNCTION public.access_v2_audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'Access audit is append only' USING ERRCODE = '23514';
END $$;
CREATE OR REPLACE TRIGGER access_v2_audit_immutable BEFORE UPDATE OR DELETE ON public.access_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_audit_immutable();

DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['authorization_rollout_state', 'access_organizations', 'organization_memberships',
    'membership_store_selections', 'membership_module_selections', 'organization_module_approvals', 'staff_access_profiles',
    'staff_brand_selections', 'staff_module_grants', 'platform_admin_assignments', 'store_access_revisions', 'store_ownership_periods',
    'access_invitations', 'invitation_store_selections', 'invitation_module_selections', 'access_onboarding_transactions', 'access_audit_events'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', name);
  END LOOP;
END $$;
COMMENT ON TABLE public.store_ownership_periods IS 'Current owner: all analytics history. Former owner: only verified [start,end) ranges. NULL start is unknown and never an unbounded historical grant.';
COMMENT ON TABLE public.authorization_rollout_state IS 'Account-wide monotonic authorization fence. Missing state with users.authorization_version=2 is blocked, never legacy fallback.';
COMMENT ON TABLE public.staff_module_grants IS 'Server manifest validates module/action/readiness. DBAC grants remain exclusively in dbac_access_grants. Corporate profiles remain read-only in the resolver.';
COMMENT ON TABLE public.access_invitations IS 'One-use proposal only. Acceptance must lock/recheck actor, account, organization and grants, establish the account-wide v2 fence, then consume and audit atomically.';
COMMIT;
