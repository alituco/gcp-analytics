import type { Pool, PoolClient } from "pg";
import type { DbUser } from "../../repositories/users.repo";
import type {
  AccessSnapshot,
  MembershipAccess,
  OrganizationAccess,
  BrandModuleApproval,
  StaffAccessProfile,
  StoreAccessRecord,
} from "./types";

export type AccessStore = StoreAccessRecord & {
  storeKey: string;
  displayName: string;
  isActive: boolean;
  comp: boolean;
  ownerFranchiseeId: number | null;
};
export type LoadedAccess = {
  user: DbUser;
  snapshot: AccessSnapshot;
  stores: AccessStore[];
  organizationNames: Record<string, string>;
};

type Queryable = Pick<PoolClient, "query">;
const integer = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("Invalid authorization database integer");
  return n;
};
const positive = (value: unknown): number => {
  const n = integer(value);
  if (n === 0) throw new Error("Invalid authorization database identifier");
  return n;
};

/** No missing-table catch or legacy fallback is allowed in this repository. */
export class AccessRepository {
  constructor(private readonly db: Pool) {}

  async load(userId: number): Promise<LoadedAccess | null> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result = await this.loadWithClient(client, userId);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** Also used inside a locked management transaction to recheck current authority. */
  async loadWithClient(
    db: Queryable,
    userId: number,
  ): Promise<LoadedAccess | null> {
    positive(userId);
    const account = await db.query(
      `SELECT to_jsonb(u) - 'password_hash' AS account,
              r.state, r.revision AS rollout_revision,
              p.is_active AS platform_active, p.revision AS platform_revision,
              d.access_level AS dbac_level,
              (extract(epoch FROM d.granted_at) * 1000000)::bigint AS dbac_revision
       FROM public.users u
       LEFT JOIN public.authorization_rollout_state r ON r.user_id=u.id
       LEFT JOIN public.platform_admin_assignments p ON p.user_id=u.id
       LEFT JOIN public.dbac_access_grants d ON d.user_id=u.id
       WHERE u.id=$1`,
      [userId],
    );
    const row = account.rows[0];
    if (!row) return null;
    const raw = row.account;
    if (raw.authorization_version !== 2 || !row.state)
      throw new Error(
        "Authorization version and enforcement record must agree",
      );
    const user: DbUser = {
      ...raw,
      id: positive(raw.id),
      franchisee_id:
        raw.franchisee_id == null ? null : positive(raw.franchisee_id),
      password_hash: null,
    };
    const membershipRows = await db.query(
      `SELECT m.*, COALESCE(f.name,o.name) AS organization_name,
              (o.is_active AND COALESCE(f.is_active,false)) AS organization_active,
              o.revision AS organization_revision,
              COALESCE((SELECT jsonb_agg(s.store_id ORDER BY s.store_id)
                        FROM public.membership_store_selections s WHERE s.membership_id=m.id),'[]') AS stores,
              COALESCE((SELECT jsonb_agg(s.module_id ORDER BY s.module_id)
                        FROM public.membership_module_selections s WHERE s.membership_id=m.id),'[]') AS modules
       FROM public.organization_memberships m
       JOIN public.access_organizations o ON o.id=m.organization_id
       LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id
       WHERE m.user_id=$1 ORDER BY m.organization_id`,
      [userId],
    );
    const organizations: OrganizationAccess[] = [];
    const organizationNames: Record<string, string> = {};
    const memberships: MembershipAccess[] = membershipRows.rows.map((m) => {
      organizations.push({
        id: m.organization_id,
        isActive: m.organization_active,
        revision: integer(m.organization_revision),
      });
      organizationNames[m.organization_id] = m.organization_name;
      return {
        id: m.id,
        userId,
        organizationId: m.organization_id,
        role: m.role,
        status: m.status,
        storeMode: m.store_mode,
        moduleMode: m.module_mode,
        selectedStoreIds: m.stores.map(positive),
        selectedModuleIds: m.modules,
        revision: integer(m.revision),
      };
    });
    const approvalRows = await db.query(
      "SELECT * FROM public.brand_module_approvals ORDER BY brand_key,module_id",
    );
    const brandModuleApprovals: BrandModuleApproval[] = approvalRows.rows.map(
      (a) => ({
        brandKey: a.brand_key,
        moduleId: a.module_id,
        enabled: a.enabled,
        revision: integer(a.revision),
      }),
    );
    const settings = await db.query(
      "SELECT revision FROM public.brand_module_settings WHERE singleton",
    );
    if (settings.rowCount !== 1)
      throw new Error("Missing brand module settings");
    const brandModulesRevision = positive(settings.rows[0].revision);
    const staffRows = await db.query(
      `SELECT p.*,
              COALESCE((SELECT jsonb_agg(b.brand_key ORDER BY b.brand_key)
                        FROM public.staff_brand_selections b WHERE b.profile_id=p.id),'[]') AS brands,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('moduleId',g.module_id,'action',g.action)
                                         ORDER BY g.module_id,g.action)
                        FROM public.staff_module_grants g WHERE g.profile_id=p.id),'[]') AS grants
       FROM public.staff_access_profiles p WHERE p.user_id=$1`,
      [userId],
    );
    const staffProfiles: StaffAccessProfile[] = staffRows.rows.map((p) => ({
      id: p.id,
      userId,
      profileKind: p.profile_kind,
      brandMode: p.brand_mode,
      brandKeys: p.brands,
      moduleGrants: p.grants,
      isActive: p.is_active,
      revision: integer(p.revision),
    }));
    const storeRows = await db.query(
      `SELECT s.id,s.store_key,s.brand_key,s.display_name,s.is_active,s.comp,s.owner_franchisee_id,
              COALESCE(f.is_active,false) AS owner_active,
              COALESCE(r.revision,0) AS ownership_revision,
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'organizationId',h.organization_id,'startDate',h.start_business_date::text,
                  'endDateExclusive',h.end_business_date::text,'isCurrent',h.is_current,'revision',h.revision)
                  ORDER BY h.start_business_date NULLS FIRST,h.id)
                FROM (
                  SELECT p.id,p.organization_id,p.start_business_date,p.end_business_date,p.is_current,p.revision
                  FROM public.store_ownership_periods p WHERE p.store_id=s.id AND NOT p.is_current
                  UNION ALL
                  SELECT o.id,o.id,p.start_business_date,NULL::date,true,COALESCE(p.revision,0)
                  FROM public.access_organizations o
                  LEFT JOIN public.store_ownership_periods p ON p.store_id=s.id AND p.organization_id=o.id AND p.is_current
                  WHERE o.legacy_franchisee_id=s.owner_franchisee_id AND f.is_active
                ) h),'[]') AS periods
       FROM public.stores s LEFT JOIN public.store_access_revisions r ON r.store_id=s.id
       LEFT JOIN public.franchisees f ON f.id=s.owner_franchisee_id
       ORDER BY s.brand_key,s.id`,
    );
    const stores: AccessStore[] = storeRows.rows.map((s) => ({
      storeId: positive(s.id),
      storeKey: s.store_key,
      brandKey: s.brand_key,
      displayName: s.display_name,
      isActive: s.is_active,
      comp: s.comp,
      ownerFranchiseeId:
        s.owner_franchisee_id == null ? null : positive(s.owner_franchisee_id),
      ownershipRevision: integer(s.ownership_revision),
      ownershipSource: {
        franchiseeId:
          s.owner_franchisee_id == null
            ? null
            : positive(s.owner_franchisee_id),
        isActive: s.owner_active,
      },
      ownershipPeriods: s.periods.map(
        (p: StoreAccessRecord["ownershipPeriods"][number]) => ({
          ...p,
          revision: integer(p.revision),
        }),
      ),
    }));
    return {
      user,
      stores,
      organizationNames,
      snapshot: {
        account: {
          userId,
          isActive: user.is_active,
          authorizationVersion: 2,
          rolloutState: row.state,
          revision: integer(
            integer(row.rollout_revision) + integer(raw.access_revision),
          ),
        },
        platformAdmin:
          row.platform_revision == null
            ? null
            : {
                isActive: row.platform_active,
                revision: integer(row.platform_revision),
              },
        organizations,
        memberships,
        brandModuleApprovals,
        brandModulesRevision,
        staffProfiles,
        dbacGrant: row.dbac_level ?? null,
        dbacRevision:
          row.dbac_revision == null ? 0 : integer(row.dbac_revision),
      },
    };
  }
}
