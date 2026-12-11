import type { PoolClient } from "pg";
import { AccessManagementError, forbidden } from "./managementInput";

type Queryable = Pick<PoolClient, "query">;
export type FranchiseeAccess = {
  id: number;
  name: string;
  isActive: boolean;
  organizationId: string | null;
  grantable: boolean;
  unavailableReason?: "inactive" | "no_ownership_evidence" | "access_suspended";
  currentStoreCount: number;
  historicalStoreCount: number;
};

/** ACL-only legacy groups are never converted from their name or FSA visibility.
 * A current ownership pointer or an existing reviewed bridge is required. */
export async function listFranchiseeAccess(
  db: Queryable,
  id?: number,
): Promise<FranchiseeAccess[]> {
  const rows = (
    await db.query(
      `SELECT f.id,f.name,f.is_active,o.id AS organization_id,o.is_active AS organization_active,
      (SELECT count(*)::int FROM public.stores s WHERE s.owner_franchisee_id=f.id) AS current_stores,
      (SELECT count(DISTINCT p.store_id)::int FROM public.store_ownership_periods p
        WHERE p.organization_id=o.id AND NOT p.is_current AND p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL) AS historical_stores
     FROM public.franchisees f LEFT JOIN public.access_organizations o ON o.legacy_franchisee_id=f.id
     WHERE ($1::bigint IS NULL OR f.id=$1) ORDER BY f.name,f.id`,
      [id ?? null],
    )
  ).rows;
  return rows.map((row) => {
    const reason = !row.is_active
      ? "inactive"
      : row.organization_active === false
        ? "access_suspended"
        : !row.organization_id && !row.current_stores
          ? "no_ownership_evidence"
          : undefined;
    return {
      id: Number(row.id),
      name: row.name,
      isActive: row.is_active,
      organizationId: row.organization_id,
      grantable: !reason,
      ...(reason ? { unavailableReason: reason } : {}),
      currentStoreCount: row.current_stores,
      historicalStoreCount: row.historical_stores,
    };
  });
}

/** Caller owns the management transaction/lock. No users, modules, memberships or
 * ownership dates are inferred. Failure of the explicit grant rolls this back. */
export async function ensureFranchiseeOrganization(
  db: Queryable,
  id: number,
  forTransfer = false,
) {
  const source = (
    await db.query(
      "SELECT id,name,is_active FROM public.franchisees WHERE id=$1 FOR UPDATE",
      [id],
    )
  ).rows[0];
  if (!source) throw new AccessManagementError(404, "franchisee_not_found");
  if (!source.is_active) return forbidden();
  const existing = (
    await db.query(
      "SELECT * FROM public.access_organizations WHERE legacy_franchisee_id=$1 FOR UPDATE",
      [id],
    )
  ).rows[0];
  if (existing) {
    if (!existing.is_active) return forbidden();
    return { organization: { ...existing, name: source.name }, created: false };
  }
  // An explicit dated transfer establishes the first real ownership pointer.
  // Routine access grants cannot turn an ACL-only container into a business.
  if (!forTransfer && !(await listFranchiseeAccess(db, id))[0]?.grantable)
    return forbidden();
  const organization = (
    await db.query(
      "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES($1,$2) RETURNING *",
      [source.name, id],
    )
  ).rows[0];
  return { organization, created: true };
}

export async function franchiseeStores(
  db: Queryable,
  franchiseeId: number,
  organizationId: string | null,
) {
  return (
    await db.query(
      `SELECT s.id,s.store_key,s.brand_key,s.display_name,s.is_active,s.owner_franchisee_id
     FROM public.stores s WHERE s.owner_franchisee_id=$1 OR EXISTS(
       SELECT 1 FROM public.store_ownership_periods p WHERE p.store_id=s.id AND p.organization_id=$2::uuid
       AND NOT p.is_current AND p.start_business_date IS NOT NULL AND p.end_business_date IS NOT NULL)
     ORDER BY s.brand_key,s.id`,
      [franchiseeId, organizationId],
    )
  ).rows;
}
