BEGIN;

CREATE TABLE IF NOT EXISTS public.brand_module_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.brand_module_approvals (
  brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  module_id text NOT NULL CHECK (module_id IN ('daily-sales','weekly-sales','hourly-sales','dunn-hot-cold-analysis')),
  enabled boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key,module_id),
  CHECK (brand_key IN ('rusty_taco','dunn_brothers')),
  CHECK (module_id <> 'dunn-hot-cold-analysis' OR brand_key = 'dunn_brothers')
);
-- Seed once from usable approvals on active, source-linked franchisees and
-- brands they actually own (or retain bounded history for). Historical flags
-- on inactive/unlinked businesses must not publish modules for the whole brand.
-- Re-running cannot restore a disabled setting or infer new module approvals.
WITH initialized AS (
  INSERT INTO public.brand_module_settings(singleton) VALUES(true)
  ON CONFLICT DO NOTHING RETURNING singleton
)
INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled)
SELECT DISTINCT a.brand_key,a.module_id,true
FROM public.organization_module_approvals a
JOIN public.access_organizations o ON o.id=a.organization_id AND o.is_active
JOIN public.franchisees f ON f.id=o.legacy_franchisee_id AND f.is_active
CROSS JOIN initialized
WHERE a.enabled AND a.brand_key IN ('rusty_taco','dunn_brothers')
  AND EXISTS (
    SELECT 1 FROM public.stores s WHERE s.brand_key=a.brand_key
      AND (s.owner_franchisee_id=f.id OR EXISTS (
        SELECT 1 FROM public.store_ownership_periods p
        WHERE p.store_id=s.id AND p.organization_id=o.id AND NOT p.is_current
          AND p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL)))
  AND (a.module_id IN ('daily-sales','weekly-sales','hourly-sales')
    OR (a.module_id='dunn-hot-cold-analysis' AND a.brand_key='dunn_brothers'))
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.access_brand_module_revision() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF OLD.brand_key IS DISTINCT FROM NEW.brand_key OR OLD.module_id IS DISTINCT FROM NEW.module_id THEN
    RAISE EXCEPTION 'Brand module keys are immutable' USING ERRCODE='23514';
  END IF;
  NEW.revision := OLD.revision + 1;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER access_brand_module_revision BEFORE UPDATE ON public.brand_module_approvals
  FOR EACH ROW EXECUTE FUNCTION public.access_brand_module_revision();
CREATE OR REPLACE TRIGGER access_brand_settings_revision BEFORE UPDATE ON public.brand_module_settings
  FOR EACH ROW EXECUTE FUNCTION public.access_v2_revision();
CREATE OR REPLACE FUNCTION public.access_brand_modules_changed() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  UPDATE public.brand_module_settings SET revision=revision+1 WHERE singleton;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER access_brand_modules_changed AFTER INSERT OR UPDATE OR DELETE ON public.brand_module_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION public.access_brand_modules_changed();

CREATE OR REPLACE VIEW public.access_franchisee_brand_keys WITH (security_barrier=true) AS
SELECT o.id AS organization_id,s.brand_key FROM public.access_organizations o
JOIN public.stores s ON s.owner_franchisee_id=o.legacy_franchisee_id
UNION
SELECT p.organization_id,s.brand_key FROM public.store_ownership_periods p
JOIN public.stores s ON s.id=p.store_id
WHERE NOT p.is_current AND p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL;
REVOKE ALL ON public.brand_module_settings,public.brand_module_approvals,public.access_franchisee_brand_keys FROM PUBLIC;
COMMENT ON TABLE public.brand_module_approvals IS 'Franchisee module availability for every current and future franchisee of a brand. Individual membership store/module restrictions still apply.';
COMMENT ON TABLE public.organization_module_approvals IS 'Historical per-franchisee approvals retained for rollback evidence only; authorization uses brand_module_approvals.';

CREATE OR REPLACE VIEW public.access_pending_invitation_admissions
WITH (security_barrier=true) AS
SELECT i.id,i.email,i.organization_id,i.expires_at
FROM public.access_invitations i
LEFT JOIN public.access_organizations o ON o.id=i.organization_id
LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id
JOIN public.users actor ON actor.id=i.issuer_user_id AND actor.is_active AND actor.authorization_version=2
JOIN public.authorization_rollout_state r ON r.user_id=actor.id AND r.state='v2_enforced'
WHERE i.status='pending' AND i.expires_at>clock_timestamp()
  AND ((i.target_kind='organization' AND o.is_active AND f.is_active)
    OR (i.target_kind='staff' AND i.issuer_context_kind='platform'))
  AND ((i.issuer_context_kind='platform' AND EXISTS (
    SELECT 1 FROM public.platform_admin_assignments p WHERE p.user_id=actor.id AND p.is_active AND p.revision=i.issuer_revision))
  OR (i.issuer_context_kind='organization' AND i.issuer_organization_id=i.organization_id AND EXISTS (
    SELECT 1 FROM public.organization_memberships m WHERE m.user_id=actor.id AND m.organization_id=i.organization_id
      AND m.status='active' AND m.revision=i.issuer_revision AND ((m.role='owner' AND i.target_role IN ('admin','viewer')) OR (m.role='admin' AND i.target_role='viewer')))))
  AND NOT EXISTS (
    SELECT 1 FROM public.invitation_module_selections selected WHERE selected.invitation_id=i.id AND NOT EXISTS (
      SELECT 1 FROM public.brand_module_approvals a JOIN public.access_franchisee_brand_keys fb ON fb.brand_key=a.brand_key
      WHERE fb.organization_id=i.organization_id AND a.module_id=selected.module_id AND a.enabled))
  AND NOT EXISTS (
    SELECT 1 FROM public.invitation_store_selections selected WHERE selected.invitation_id=i.id
      AND NOT EXISTS (
        SELECT 1 FROM public.stores s WHERE s.id=selected.store_id AND s.owner_franchisee_id=f.id)
      AND NOT EXISTS (
        SELECT 1 FROM public.store_ownership_periods p
        WHERE p.organization_id=i.organization_id AND p.store_id=selected.store_id
          AND NOT p.is_current AND p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL));

REVOKE ALL ON public.access_pending_invitation_admissions FROM PUBLIC;
COMMENT ON VIEW public.access_pending_invitation_admissions IS
  'Nonsecret signup admission from active franchisees, current source-store ownership or bounded former ownership, current issuer authority, and approved modules. This view creates no account or grant; callback revalidation remains mandatory.';


COMMIT;
