BEGIN;

-- Signup admission must use the same franchisee scope as invitation creation
-- and acceptance. Current ownership comes from stores.owner_franchisee_id;
-- a new store needs no fabricated acquisition date or initial ledger row.
-- Only bounded, noncurrent ledger periods establish former-owner access.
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
      SELECT 1 FROM public.organization_module_approvals a WHERE a.organization_id=i.organization_id AND a.module_id=selected.module_id AND a.enabled))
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
