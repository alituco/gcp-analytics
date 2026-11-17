import { createHash, randomBytes } from "node:crypto";
import {
  getActingIdentity,
  requireImpersonationActor,
} from "../auth/impersonation";
import type { Pool, PoolClient } from "pg";
import { ACCESS_MANIFEST } from "./manifest";
import { readBrandModules } from "./brandModules";
import { AccessRepository } from "./repository";
import {
  ensureFranchiseeOrganization,
  franchiseeStores,
  listFranchiseeAccess,
} from "./franchisees";
import {
  authorizeMembershipRoleChange,
  parseContextSelection,
  resolveAccessContext,
} from "./policy";
import type { ResolvedAccessContext } from "./types";
import {
  AccessManagementError,
  badInput,
  forbidden,
  object,
  text,
  uuid,
  integer,
  boolean,
  choice,
  list,
  date,
  email,
  moduleId,
  expectedRevision,
  membershipProposal,
  proposalFields,
  staffProposal,
  staffProposalFields,
  type MembershipProposal,
  type StaffProposal,
} from "./managementInput";

export type ManagementActor = { userId: number; contextHeader: unknown };
export type ManagementCommand =
  | "organization.create"
  | "organization.update"
  | "user.update"
  | "platform.set"
  | "staff.set"
  | "dbac.set"
  | "modules.set"
  | "brand-modules.set"
  | "ownership.initialize"
  | "ownership.transfer"
  | "ownership.history"
  | "membership.create"
  | "membership.update"
  | "membership.revoke"
  | "invitation.create"
  | "invitation.staff.create"
  | "invitation.revoke";
export type ManagementTarget = {
  franchiseeId?: string;
  organizationId?: string;
  userId?: string;
  storeId?: string;
  membershipId?: string;
  invitationId?: string;
};
const mutationFields = ["expectedRevision", "reason"];

export async function lockAccessManagement(client: PoolClient): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('access-v2-management',0))",
  );
}
async function lockActor(client: PoolClient, actor: ManagementActor) {
  const userId = integer(actor.userId);
  const selection = parseContextSelection(actor.contextHeader);
  if (!selection.ok) return forbidden();
  await client.query("SELECT id FROM public.users WHERE id=$1 FOR UPDATE", [
    userId,
  ]);
  await client.query(
    "SELECT user_id FROM public.authorization_rollout_state WHERE user_id=$1 FOR UPDATE",
    [userId],
  );
  await client.query(
    "SELECT user_id FROM public.platform_admin_assignments WHERE user_id=$1 FOR UPDATE",
    [userId],
  );
  if (selection.value.kind === "organization") {
    await client.query(
      "SELECT id FROM public.access_organizations WHERE id=$1 FOR UPDATE",
      [selection.value.id],
    );
    await client.query(
      "SELECT id FROM public.organization_memberships WHERE user_id=$1 AND organization_id=$2 FOR UPDATE",
      [userId, selection.value.id],
    );
  } else if (selection.value.kind === "account") {
    await client.query(
      "SELECT id FROM public.organization_memberships WHERE user_id=$1 ORDER BY organization_id FOR UPDATE",
      [userId],
    );
    await client.query(
      "SELECT o.id FROM public.access_organizations o JOIN public.organization_memberships m ON m.organization_id=o.id WHERE m.user_id=$1 ORDER BY o.id FOR UPDATE OF o",
      [userId],
    );
  }
  return selection.value;
}
function platform(context: ResolvedAccessContext) {
  if (context.kind !== "platform") return forbidden();
}
function teamAccess(context: ResolvedAccessContext, organizationId: string) {
  if (context.kind === "platform") return;
  if (
    context.kind !== "organization" ||
    context.organization.id !== organizationId ||
    context.membership.role === "viewer"
  )
    return forbidden();
}
async function organization(
  client: PoolClient,
  id: string,
  requireActive = true,
) {
  const row = (
    await client.query(
      "SELECT * FROM public.access_organizations WHERE id=$1 FOR UPDATE",
      [id],
    )
  ).rows[0];
  if (!row) throw new AccessManagementError(404, "organization_not_found");
  const source = (
    await client.query(
      "SELECT name,is_active FROM public.franchisees WHERE id=$1 FOR UPDATE",
      [row.legacy_franchisee_id],
    )
  ).rows[0];
  if (requireActive && (!row.is_active || !source?.is_active))
    return forbidden();
  row.source_active = source?.is_active === true;
  if (source) row.name = source.name;
  return row;
}
async function activeTarget(client: PoolClient, userId: number) {
  const row = (
    await client.query(
      "SELECT id,is_active,access_revision,email FROM public.users WHERE id=$1 FOR UPDATE",
      [userId],
    )
  ).rows[0];
  if (!row || !row.is_active) return forbidden();
  return row;
}

/** Called again during invitation acceptance, never just at invitation creation. */
export async function validateMembershipScopeWithClient(
  client: PoolClient,
  organizationId: string,
  proposal: MembershipProposal,
): Promise<void> {
  await organization(client, organizationId);
  const checked = membershipProposal(proposal);
  const eligible = await client.query<{ store_id: string }>(
    `SELECT s.id AS store_id FROM public.stores s JOIN public.access_organizations o ON o.legacy_franchisee_id=s.owner_franchisee_id WHERE o.id=$1
     UNION SELECT store_id FROM public.store_ownership_periods WHERE organization_id=$1 AND NOT is_current AND start_business_date IS NOT NULL AND end_business_date IS NOT NULL`,
    [organizationId],
  );
  const stores = new Set(eligible.rows.map((row) => Number(row.store_id)));
  if (checked.selectedStoreIds.some((id) => !stores.has(id)))
    return forbidden();
  const approvals = await client.query<{ module_id: string }>(
    "SELECT DISTINCT a.module_id FROM public.brand_module_approvals a JOIN public.access_franchisee_brand_keys fb ON fb.brand_key=a.brand_key WHERE fb.organization_id=$1 AND a.enabled",
    [organizationId],
  );
  const modules = new Set(approvals.rows.map((row) => row.module_id));
  if (
    checked.selectedModuleIds.some(
      (id) =>
        !modules.has(id) || !ACCESS_MANIFEST[moduleId(id)].franchiseeEligible,
    )
  )
    return forbidden();
}

export async function validateStaffProposalWithClient(
  client: PoolClient,
  proposal: StaffProposal,
): Promise<StaffProposal> {
  const checked = staffProposal(proposal);
  const known = await client.query<{ brand_key: string }>(
    "SELECT brand_key FROM public.brands WHERE brand_key=ANY($1::text[])",
    [checked.brandKeys],
  );
  if (known.rowCount !== checked.brandKeys.length) return forbidden();
  return checked;
}

export type InvitationAuthority = {
  target_kind?: "organization" | "staff";
  organization_id: string | null;
  issuer_user_id: string | number;
  issuer_context_kind: "platform" | "organization";
  issuer_organization_id: string | null;
  issuer_revision: string | number;
  target_role: "owner" | "admin" | "viewer" | null;
};
/** Caller must hold lockAccessManagement and use the same transaction as acceptance. */
export async function requireInvitationIssuerWithClient(
  client: PoolClient,
  repository: AccessRepository,
  invitation: InvitationAuthority,
  targetUserId?: number,
): Promise<ResolvedAccessContext> {
  const actor = {
    userId: integer(invitation.issuer_user_id),
    contextHeader:
      invitation.issuer_context_kind === "platform"
        ? "platform"
        : `organization:${invitation.issuer_organization_id}`,
  };
  const selection = await lockActor(client, actor);
  const loaded = await repository.loadWithClient(client, actor.userId);
  if (!loaded) return forbidden();
  const resolved = resolveAccessContext(loaded.snapshot, selection);
  if (!resolved.ok) return forbidden();
  const revision =
    resolved.value.kind === "platform"
      ? loaded.snapshot.platformAdmin?.revision
      : resolved.value.kind === "organization"
        ? resolved.value.membership.revision
        : 0;
  if (revision !== Number(invitation.issuer_revision)) return forbidden();
  if (invitation.target_kind === "staff") {
    platform(resolved.value);
    if (invitation.organization_id !== null || invitation.target_role !== null)
      return forbidden();
    return resolved.value;
  }
  if (!invitation.organization_id || !invitation.target_role)
    return forbidden();
  const decision = authorizeMembershipRoleChange(resolved.value, {
    organizationId: invitation.organization_id,
    targetUserId,
    currentRole: null,
    nextRole: invitation.target_role,
  });
  if (!decision.ok) return forbidden();
  return resolved.value;
}

export class AccessManagementService {
  private readonly repository: AccessRepository;
  constructor(private readonly db: Pool) {
    this.repository = new AccessRepository(db);
  }

  private async transaction<T>(
    actor: ManagementActor,
    target: ManagementTarget | undefined,
    work: (client: PoolClient, context: ResolvedAccessContext) => Promise<T>,
  ): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='10s'");
      await lockAccessManagement(client);
      const acting = getActingIdentity();
      if (acting && acting.actor.userId !== actor.userId) {
        if (acting.effectiveUserId !== actor.userId) return forbidden();
        await client.query(
          "SELECT id FROM public.users WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE",
          [[acting.actor.userId, actor.userId]],
        );
        try {
          await requireImpersonationActor(client, acting.actor, true);
        } catch {
          return forbidden();
        }
      }
      const selected = await lockActor(client, actor);
      const loaded = await this.repository.loadWithClient(client, actor.userId);
      if (!loaded) return forbidden();
      const resolved = resolveAccessContext(loaded.snapshot, selected);
      if (!resolved.ok) return forbidden();
      let context = resolved.value;
      if (context.kind === "account") {
        let organizationId = target?.organizationId
          ? uuid(target.organizationId)
          : undefined;
        if (!organizationId && target?.franchiseeId)
          organizationId = (
            await client.query(
              "SELECT id FROM public.access_organizations WHERE legacy_franchisee_id=$1",
              [integer(target.franchiseeId)],
            )
          ).rows[0]?.id;
        if (!organizationId && target?.invitationId) {
          const invitation = (
            await client.query(
              "SELECT organization_id FROM public.access_invitations WHERE id=$1 FOR UPDATE",
              [uuid(target.invitationId)],
            )
          ).rows[0];
          organizationId = invitation?.organization_id ?? undefined;
        }
        const authority =
          context.contexts.find((child) => child.kind === "platform") ??
          context.contexts.find(
            (child) =>
              child.kind === "organization" &&
              child.organization.id === organizationId,
          );
        if (!authority) return forbidden();
        context = authority;
      }
      const result = await work(client, context);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof AccessManagementError) throw error;
      const code = (error as { code?: string }).code;
      if (["23505", "23P01", "40001", "40P01", "55P03"].includes(code ?? ""))
        throw new AccessManagementError(409, "access_change_conflict");
      if (["23514", "23503", "22P02"].includes(code ?? ""))
        throw new AccessManagementError(400, "invalid_access_change");
      throw new AccessManagementError(503, "access_management_unavailable");
    } finally {
      client.release();
    }
  }

  async overview(actor: ManagementActor): Promise<unknown> {
    return this.transaction(actor, undefined, async (client, context) => {
      platform(context);
      const users =
        await client.query(`SELECT u.id,u.email,u.is_active,u.authorization_version,u.access_revision,
        r.state AS rollout_state,COALESCE(p.is_active,false) AS platform_admin,p.revision AS platform_revision,
        d.access_level AS dbac_access,(extract(epoch FROM d.granted_at)*1000000)::bigint AS dbac_revision
        FROM public.users u LEFT JOIN public.authorization_rollout_state r ON r.user_id=u.id
        LEFT JOIN public.platform_admin_assignments p ON p.user_id=u.id LEFT JOIN public.dbac_access_grants d ON d.user_id=u.id ORDER BY u.id`);
      const organizations = await client.query(
        `SELECT o.id,COALESCE(f.name,o.name) AS name,o.legacy_franchisee_id,o.is_active,o.revision,o.created_at,o.updated_at
        FROM public.access_organizations o LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id ORDER BY name,o.id`,
      );
      const memberships = await client.query(
        `SELECT m.id,m.user_id,m.organization_id,m.role,m.status,m.store_mode,m.module_mode,m.revision,
        u.email,u.is_active AS account_active,COALESCE(f.name,o.name) AS organization_name,
        o.legacy_franchisee_id AS franchisee_id,o.is_active AS organization_active,f.is_active AS franchisee_active,
        COALESCE((SELECT jsonb_agg(s.store_id ORDER BY s.store_id) FROM public.membership_store_selections s WHERE s.membership_id=m.id),'[]') AS selected_store_ids,
        COALESCE((SELECT jsonb_agg(s.module_id ORDER BY s.module_id) FROM public.membership_module_selections s WHERE s.membership_id=m.id),'[]') AS selected_module_ids
        FROM public.organization_memberships m JOIN public.users u ON u.id=m.user_id
        JOIN public.access_organizations o ON o.id=m.organization_id LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id
        ORDER BY u.email,organization_name,m.id`,
      );
      const stores =
        await client.query(`SELECT s.id,s.store_key,s.brand_key,s.display_name,s.is_active,s.owner_franchisee_id,
        COALESCE(r.revision,0) AS ownership_revision,COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.start_business_date NULLS FIRST)
          FROM public.store_ownership_periods h WHERE h.store_id=s.id),'[]') AS ownership_periods
        FROM public.stores s LEFT JOIN public.store_access_revisions r ON r.store_id=s.id ORDER BY s.brand_key,s.id`);
      const profiles =
        await client.query(`SELECT p.*,COALESCE((SELECT jsonb_agg(b.brand_key) FROM public.staff_brand_selections b WHERE b.profile_id=p.id),'[]') AS brands,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('moduleId',g.module_id,'action',g.action)) FROM public.staff_module_grants g WHERE g.profile_id=p.id),'[]') AS grants FROM public.staff_access_profiles p ORDER BY p.user_id`);
      const brands = await client.query(
        "SELECT brand_key,display_name FROM public.brands ORDER BY brand_key",
      );
      const audit = await client.query(
        "SELECT * FROM public.access_audit_events ORDER BY id DESC LIMIT 100",
      );
      const invitations = await client.query(
        `SELECT i.id,i.email,i.target_kind,i.target_role,i.status,i.expires_at,i.revision,
        i.organization_id,COALESCE(f.name,o.name) AS organization_name,o.legacy_franchisee_id AS franchisee_id,
        i.store_mode,i.module_mode,
        COALESCE((SELECT jsonb_agg(s.store_id ORDER BY s.store_id) FROM public.invitation_store_selections s WHERE s.invitation_id=i.id),'[]') AS selected_store_ids,
        COALESCE((SELECT jsonb_agg(s.module_id ORDER BY s.module_id) FROM public.invitation_module_selections s WHERE s.invitation_id=i.id),'[]') AS selected_module_ids,
        i.staff_profile_kind,i.staff_brand_mode,i.staff_brand_keys,i.staff_module_grants,i.staff_dbac_access
        FROM public.access_invitations i LEFT JOIN public.access_organizations o ON o.id=i.organization_id
        LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id ORDER BY i.created_at DESC,i.id LIMIT 200`,
      );
      return {
        franchisees: await listFranchiseeAccess(client),
        users: users.rows,
        organizations: organizations.rows,
        memberships: memberships.rows,
        stores: stores.rows,
        staffProfiles: profiles.rows,
        brands: brands.rows,
        modules: ACCESS_MANIFEST,
        brandModules: await readBrandModules(client),
        audit: audit.rows,
        invitations: invitations.rows,
      };
    });
  }

  async team(actor: ManagementActor, organizationId: string): Promise<unknown> {
    const id = uuid(organizationId);
    return this.transaction(
      actor,
      { organizationId: id },
      async (client, context) => {
        teamAccess(context, id);
        const org = await organization(client, id, context.kind !== "platform");
        return this.teamData(client, org);
      },
    );
  }

  private async teamData(
    client: PoolClient,
    org: {
      id: string | null;
      legacy_franchisee_id: number | string | null;
      [key: string]: unknown;
    },
  ) {
    const id = org.id;
    const members = await client.query(
      `SELECT m.*,u.email,u.is_active AS account_active,
        COALESCE((SELECT jsonb_agg(s.store_id ORDER BY s.store_id) FROM public.membership_store_selections s WHERE s.membership_id=m.id),'[]') AS selected_store_ids,
        COALESCE((SELECT jsonb_agg(s.module_id ORDER BY s.module_id) FROM public.membership_module_selections s WHERE s.membership_id=m.id),'[]') AS selected_module_ids
        FROM public.organization_memberships m JOIN public.users u ON u.id=m.user_id WHERE m.organization_id=$1 ORDER BY u.email`,
      [id],
    );
    const invitations = await client.query(
      `SELECT i.id,i.email,i.target_kind,i.target_role,i.status,i.expires_at,i.revision,
      i.organization_id,COALESCE(f.name,o.name) AS organization_name,o.legacy_franchisee_id AS franchisee_id,
      i.store_mode,i.module_mode,
      COALESCE((SELECT jsonb_agg(s.store_id ORDER BY s.store_id) FROM public.invitation_store_selections s WHERE s.invitation_id=i.id),'[]') AS selected_store_ids,
      COALESCE((SELECT jsonb_agg(s.module_id ORDER BY s.module_id) FROM public.invitation_module_selections s WHERE s.invitation_id=i.id),'[]') AS selected_module_ids,
      i.staff_profile_kind,i.staff_brand_mode,i.staff_brand_keys,i.staff_module_grants,i.staff_dbac_access
      FROM public.access_invitations i LEFT JOIN public.access_organizations o ON o.id=i.organization_id
      LEFT JOIN public.franchisees f ON f.id=o.legacy_franchisee_id WHERE i.organization_id=$1 ORDER BY i.created_at DESC,i.id`,
      [id],
    );
    const modules = await client.query(
      `SELECT a.brand_key,a.module_id,a.enabled,a.revision FROM public.brand_module_approvals a
       WHERE a.brand_key IN (SELECT brand_key FROM public.stores WHERE owner_franchisee_id=$2
         UNION SELECT brand_key FROM public.access_franchisee_brand_keys WHERE organization_id=$1)
       ORDER BY a.brand_key,a.module_id`,
      [id, org.legacy_franchisee_id],
    );
    const stores = await franchiseeStores(
      client,
      Number(org.legacy_franchisee_id),
      id,
    );
    return {
      organization: org,
      members: members.rows,
      invitations: invitations.rows,
      modules: modules.rows,
      stores,
    };
  }

  async franchiseeTeam(
    actor: ManagementActor,
    franchiseeId: string,
  ): Promise<unknown> {
    const id = integer(franchiseeId);
    return this.transaction(
      actor,
      { franchiseeId: String(id) },
      async (client, context) => {
        const source = (await listFranchiseeAccess(client, id))[0];
        if (!source)
          throw new AccessManagementError(404, "franchisee_not_found");
        if (!source.organizationId) {
          platform(context);
          return this.teamData(client, {
            id: null,
            name: source.name,
            is_active: source.isActive,
            legacy_franchisee_id: id,
            revision: 0,
          });
        }
        teamAccess(context, source.organizationId);
        return this.teamData(
          client,
          await organization(
            client,
            source.organizationId,
            context.kind !== "platform",
          ),
        );
      },
    );
  }

  async mutate(
    actor: ManagementActor,
    command: ManagementCommand,
    target: ManagementTarget,
    body: unknown,
  ): Promise<unknown> {
    return this.transaction(actor, target, async (client, context) => {
      if (command === "modules.set") {
        platform(context);
        throw new AccessManagementError(400, "brand_modules_managed_globally");
      }
      if (target.franchiseeId !== undefined) {
        if (
          ![
            "membership.create",
            "membership.update",
            "membership.revoke",
            "invitation.create",
          ].includes(command)
        )
          return badInput();
        const ensured = await ensureFranchiseeOrganization(
          client,
          integer(target.franchiseeId),
        );
        if (ensured.created) platform(context);
        target = { ...target, organizationId: ensured.organization.id };
        if (
          ensured.created &&
          ["invitation.create", "membership.create"].includes(command)
        ) {
          if (!body || typeof body !== "object" || Array.isArray(body))
            return badInput();
          expectedRevision(
            0,
            (body as Record<string, unknown>).expectedRevision,
          );
          body = { ...body, expectedRevision: ensured.organization.revision };
        }
      }
      let result: {
        type: string;
        id: string;
        previous: number;
        revision: number;
        data: unknown;
      };
      let input: Record<string, unknown>;
      switch (command) {
        case "organization.create": {
          platform(context);
          throw new AccessManagementError(400, "existing_franchisee_required");
        }
        case "organization.update": {
          platform(context);
          input = object(body, [...mutationFields, "name", "isActive"]);
          const id = uuid(target.organizationId);
          const row = await organization(client, id, false);
          expectedRevision(row.revision, input.expectedRevision);
          if (input.name === undefined && input.isActive === undefined)
            return badInput();
          if (input.name !== undefined && text(input.name) !== row.name)
            return badInput();
          if (input.isActive === true && !row.source_active) return forbidden();
          const updated = (
            await client.query(
              "UPDATE public.access_organizations SET name=$2,is_active=$3 WHERE id=$1 RETURNING *",
              [
                id,
                input.name === undefined ? row.name : text(input.name),
                input.isActive === undefined
                  ? row.is_active
                  : boolean(input.isActive),
              ],
            )
          ).rows[0];
          result = {
            type: "organization",
            id,
            previous: Number(row.revision),
            revision: Number(updated.revision),
            data: updated,
          };
          break;
        }
        case "user.update": {
          platform(context);
          input = object(body, [...mutationFields, "isActive"]);
          const userId = integer(target.userId);
          const row = (
            await client.query(
              "SELECT id,is_active,access_revision FROM public.users WHERE id=$1 FOR UPDATE",
              [userId],
            )
          ).rows[0];
          if (!row) throw new AccessManagementError(404, "user_not_found");
          expectedRevision(row.access_revision, input.expectedRevision);
          const active = boolean(input.isActive);
          if (!active) await this.requireReplacementAdmin(client, userId);
          const updated = (
            await client.query(
              `UPDATE public.users SET
                legacy_auth_valid_after = CASE
                  WHEN auth_policy='legacy' AND is_active IS DISTINCT FROM $2::boolean
                    THEN GREATEST(legacy_auth_valid_after,clock_timestamp())
                  ELSE legacy_auth_valid_after END,
                is_active=$2,updated_at=now()
               WHERE id=$1 RETURNING id,is_active,access_revision`,
              [userId, active],
            )
          ).rows[0];
          if (!active)
            await client.query(
              "UPDATE public.auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",
              [userId],
            );
          result = {
            type: "user",
            id: String(userId),
            previous: Number(row.access_revision),
            revision: Number(updated.access_revision),
            data: updated,
          };
          break;
        }
        case "platform.set": {
          platform(context);
          input = object(body, [...mutationFields, "isActive"]);
          const userId = integer(target.userId);
          await activeTarget(client, userId);
          const row = (
            await client.query(
              "SELECT * FROM public.platform_admin_assignments WHERE user_id=$1 FOR UPDATE",
              [userId],
            )
          ).rows[0];
          expectedRevision(row?.revision, input.expectedRevision);
          const active = boolean(input.isActive);
          if (!active) await this.requireReplacementAdmin(client, userId);
          await this.requireEnforcedAccount(client, userId);
          const updated = (
            await client.query(
              "INSERT INTO public.platform_admin_assignments(user_id,is_active) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET is_active=EXCLUDED.is_active RETURNING *",
              [userId, active],
            )
          ).rows[0];
          result = {
            type: "platform",
            id: String(userId),
            previous: Number(row?.revision ?? 0),
            revision: Number(updated.revision),
            data: updated,
          };
          break;
        }
        case "staff.set": {
          platform(context);
          input = object(body, [
            ...mutationFields,
            "profileKind",
            "brandMode",
            "brandKeys",
            "moduleGrants",
            "isActive",
          ]);
          const userId = integer(target.userId);
          await activeTarget(client, userId);
          const row = (
            await client.query(
              "SELECT * FROM public.staff_access_profiles WHERE user_id=$1 FOR UPDATE",
              [userId],
            )
          ).rows[0];
          expectedRevision(row?.revision, input.expectedRevision);
          const kind = choice(input.profileKind, [
            "corporate_viewer",
            "custom_staff",
          ] as const);
          const brandMode = choice(input.brandMode, [
            "all",
            "selected",
          ] as const);
          const brandKeys = list(
            input.brandKeys,
            (item) => text(item, 80),
            100,
          );
          if (brandMode === "all" && brandKeys.length) return badInput();
          const grants = list(
            input.moduleGrants,
            (item) => {
              const grant = object(item, ["moduleId", "action"]);
              const id = moduleId(grant.moduleId);
              const action = choice(grant.action, ["read", "export"] as const);
              if (
                !ACCESS_MANIFEST[id].corporateEligible ||
                !ACCESS_MANIFEST[id].actions.includes(action)
              )
                return forbidden();
              return { id, action };
            },
            100,
          );
          if (
            new Set(grants.map((grant) => `${grant.id}:${grant.action}`))
              .size !== grants.length
          )
            return badInput();
          await this.requireEnforcedAccount(client, userId);
          const updated = (
            await client.query(
              `INSERT INTO public.staff_access_profiles(user_id,profile_kind,brand_mode,is_active) VALUES($1,$2,$3,$4)
            ON CONFLICT(user_id) DO UPDATE SET profile_kind=EXCLUDED.profile_kind,brand_mode=EXCLUDED.brand_mode,is_active=EXCLUDED.is_active RETURNING id`,
              [userId, kind, brandMode, boolean(input.isActive)],
            )
          ).rows[0];
          await client.query(
            "DELETE FROM public.staff_brand_selections WHERE profile_id=$1",
            [updated.id],
          );
          await client.query(
            "DELETE FROM public.staff_module_grants WHERE profile_id=$1",
            [updated.id],
          );
          for (const brand of brandKeys)
            await client.query(
              "INSERT INTO public.staff_brand_selections VALUES($1,$2)",
              [updated.id, brand],
            );
          for (const grant of grants)
            await client.query(
              "INSERT INTO public.staff_module_grants VALUES($1,$2,$3)",
              [updated.id, grant.id, grant.action],
            );
          const final = (
            await client.query(
              "SELECT * FROM public.staff_access_profiles WHERE id=$1",
              [updated.id],
            )
          ).rows[0];
          result = {
            type: "staff",
            id: final.id,
            previous: Number(row?.revision ?? 0),
            revision: Number(final.revision),
            data: final,
          };
          break;
        }
        case "dbac.set": {
          platform(context);
          input = object(body, [...mutationFields, "accessLevel"]);
          const userId = integer(target.userId);
          await activeTarget(client, userId);
          const row = (
            await client.query(
              "SELECT access_level,(extract(epoch FROM granted_at)*1000000)::bigint AS revision FROM public.dbac_access_grants WHERE user_id=$1 FOR UPDATE",
              [userId],
            )
          ).rows[0];
          expectedRevision(row?.revision, input.expectedRevision);
          const level = choice(input.accessLevel, [
            "none",
            "read",
            "manage",
          ] as const);
          if (level === "none")
            await client.query(
              "DELETE FROM public.dbac_access_grants WHERE user_id=$1",
              [userId],
            );
          else
            await client.query(
              "INSERT INTO public.dbac_access_grants(user_id,access_level,granted_by,granted_at) VALUES($1,$2,$3,clock_timestamp()) ON CONFLICT(user_id) DO UPDATE SET access_level=EXCLUDED.access_level,granted_by=EXCLUDED.granted_by,granted_at=EXCLUDED.granted_at",
              [userId, level, context.userId],
            );
          const updated = (
            await client.query(
              "SELECT access_level,(extract(epoch FROM granted_at)*1000000)::bigint AS revision FROM public.dbac_access_grants WHERE user_id=$1",
              [userId],
            )
          ).rows[0];
          result = {
            type: "dbac",
            id: String(userId),
            previous: Number(row?.revision ?? 0),
            revision: Number(updated?.revision ?? 0),
            data: updated ?? { access_level: "none", revision: 0 },
          };
          break;
        }
        case "brand-modules.set": {
          platform(context);
          input = object(body, [...mutationFields, "approvals"]);
          const previous = (
            await client.query(
              "SELECT revision FROM public.brand_module_settings WHERE singleton FOR UPDATE",
            )
          ).rows[0];
          if (!previous)
            throw new AccessManagementError(
              503,
              "access_management_unavailable",
            );
          expectedRevision(previous.revision, input.expectedRevision);
          const approvals = list(
            input.approvals,
            (item) => {
              const approval = object(item, [
                "brandKey",
                "moduleId",
                "enabled",
              ]);
              const module = moduleId(approval.moduleId);
              const brand = text(approval.brandKey, 80);
              const definition = ACCESS_MANIFEST[module];
              if (
                !definition.franchiseeEligible ||
                !Object.hasOwn(definition.readiness, brand) ||
                (definition.readiness as Record<string, string>)[brand] !==
                  "ready"
              )
                return forbidden();
              return { module, brand, enabled: boolean(approval.enabled) };
            },
            200,
          );
          if (
            new Set(approvals.map((a) => `${a.brand}:${a.module}`)).size !==
            approvals.length
          )
            return badInput();
          await client.query(
            "UPDATE public.brand_module_approvals SET enabled=false WHERE enabled",
          );
          for (const approval of approvals)
            await client.query(
              `INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES($1,$2,$3)
             ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=EXCLUDED.enabled`,
              [approval.brand, approval.module, approval.enabled],
            );
          const settings = await readBrandModules(client);
          result = {
            type: "brand_modules",
            id: "all",
            previous: Number(previous.revision),
            revision: settings.revision,
            data: settings,
          };
          break;
        }
        case "ownership.initialize":
        case "ownership.transfer":
        case "ownership.history": {
          platform(context);
          input = object(body, [
            ...mutationFields,
            "organizationId",
            "franchiseeId",
            "startDate",
            "endDateExclusive",
            "effectiveDate",
            "evidence",
          ]);
          const storeId = integer(target.storeId);
          const store = (
            await client.query(
              "SELECT id,owner_franchisee_id FROM public.stores WHERE id=$1 FOR UPDATE",
              [storeId],
            )
          ).rows[0];
          if (!store) throw new AccessManagementError(404, "store_not_found");
          const revision = Number(
            (
              await client.query(
                "SELECT revision FROM public.store_access_revisions WHERE store_id=$1 FOR UPDATE",
                [storeId],
              )
            ).rows[0]?.revision ?? 0,
          );
          expectedRevision(revision, input.expectedRevision);
          if (
            (input.franchiseeId === undefined) ===
            (input.organizationId === undefined)
          )
            return badInput();
          const orgId =
            input.franchiseeId === undefined
              ? uuid(input.organizationId)
              : (
                  await ensureFranchiseeOrganization(
                    client,
                    integer(input.franchiseeId),
                    true,
                  )
                ).organization.id;
          const org = await organization(client, orgId);
          const evidence = text(input.evidence, 1000);
          const current = (
            await client.query(
              "SELECT * FROM public.store_ownership_periods WHERE store_id=$1 AND is_current FOR UPDATE",
              [storeId],
            )
          ).rows[0];
          if (command === "ownership.history") {
            const start = date(input.startDate),
              end = date(input.endDateExclusive);
            if (start >= end || input.effectiveDate !== undefined)
              return badInput();
            await client.query(
              "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence) VALUES($1,$2,$3,$4,$5)",
              [storeId, orgId, start, end, evidence],
            );
          } else {
            if (
              !org.legacy_franchisee_id ||
              input.endDateExclusive !== undefined
            )
              return badInput();
            let start: string | null;
            if (command === "ownership.transfer") {
              if (
                current?.organization_id === orgId ||
                Number(store.owner_franchisee_id) ===
                  Number(org.legacy_franchisee_id) ||
                input.startDate !== undefined
              )
                return badInput();
              start = date(input.effectiveDate);
              if (start > new Date().toISOString().slice(0, 10))
                return badInput();
              if (current) {
                await client.query(
                  "UPDATE public.store_ownership_periods SET is_current=false,end_business_date=$2 WHERE id=$1",
                  [current.id, start],
                );
              } else if (store.owner_franchisee_id != null) {
                const previousSource = (
                  await client.query(
                    "SELECT id,is_active FROM public.franchisees WHERE id=$1 FOR UPDATE",
                    [store.owner_franchisee_id],
                  )
                ).rows[0];
                if (previousSource?.is_active) {
                  const priorBridge = (
                    await client.query(
                      "SELECT id FROM public.access_organizations WHERE legacy_franchisee_id=$1 FOR UPDATE",
                      [store.owner_franchisee_id],
                    )
                  ).rows[0];
                  const previousOrg =
                    priorBridge?.id ??
                    (
                      await ensureFranchiseeOrganization(
                        client,
                        Number(store.owner_franchisee_id),
                      )
                    ).organization.id;
                  // The transfer date is explicit, but the acquisition date is
                  // unknown. This row grants NO former-owner history by itself.
                  await client.query(
                    "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,is_current,evidence) VALUES($1,$2,NULL,$3,false,$4)",
                    [storeId, previousOrg, start, evidence],
                  );
                }
              }
            } else {
              // Legacy initialization may record acquisition evidence for the
              // existing owner, but cannot bypass a dated ownership transfer.
              if (
                Number(store.owner_franchisee_id) !==
                Number(org.legacy_franchisee_id)
              )
                throw new AccessManagementError(
                  409,
                  "ownership_transfer_required",
                );
              if (current || input.effectiveDate !== undefined)
                return badInput();
              start = input.startDate === null ? null : date(input.startDate);
              if (start && start > new Date().toISOString().slice(0, 10))
                return badInput();
            }
            await client.query(
              "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,$3,true,$4)",
              [storeId, orgId, start, evidence],
            );
            await client.query(
              "UPDATE public.stores SET owner_franchisee_id=$2,updated_at=now() WHERE id=$1",
              [storeId, org.legacy_franchisee_id],
            );
          }
          const final = (
            await client.query(
              "SELECT revision FROM public.store_access_revisions WHERE store_id=$1",
              [storeId],
            )
          ).rows[0];
          result = {
            type: "store",
            id: String(storeId),
            previous: revision,
            revision: Number(final.revision),
            data: { storeId, revision: Number(final.revision) },
          };
          break;
        }
        case "membership.create":
        case "membership.update":
        case "membership.revoke": {
          // Team managers add outsiders only through recipient-accepted invitations.
          // Direct assignment remains an explicit platform administration action.
          if (command === "membership.create") platform(context);
          input = object(
            body,
            command === "membership.revoke"
              ? mutationFields
              : [...mutationFields, ...proposalFields, "userId", "status"],
          );
          const orgId = uuid(target.organizationId);
          teamAccess(context, orgId);
          const org = await organization(client, orgId);
          const current =
            command === "membership.create"
              ? null
              : (
                  await client.query(
                    "SELECT * FROM public.organization_memberships WHERE id=$1 AND organization_id=$2 FOR UPDATE",
                    [uuid(target.membershipId), orgId],
                  )
                ).rows[0];
          if (command !== "membership.create" && !current)
            throw new AccessManagementError(404, "membership_not_found");
          expectedRevision(
            current?.revision ?? org.revision,
            input.expectedRevision,
          );
          const userId = current
            ? Number(current.user_id)
            : integer(input.userId);
          if (current && input.userId !== undefined) return badInput();
          if (command !== "membership.revoke")
            await activeTarget(client, userId);
          const proposal =
            command === "membership.revoke" ? null : membershipProposal(input);
          const permitted = authorizeMembershipRoleChange(context, {
            organizationId: orgId,
            targetUserId: userId,
            currentRole: current?.role ?? null,
            nextRole: proposal?.role ?? null,
          });
          if (!permitted.ok) return forbidden();
          if (!proposal) {
            const updated = (
              await client.query(
                "UPDATE public.organization_memberships SET status='revoked' WHERE id=$1 RETURNING *",
                [current.id],
              )
            ).rows[0];
            result = {
              type: "membership",
              id: updated.id,
              previous: Number(current.revision),
              revision: Number(updated.revision),
              data: updated,
            };
          } else {
            await validateMembershipScopeWithClient(client, orgId, proposal);
            await this.requireEnforcedAccount(client, userId);
            const status =
              input.status === undefined
                ? "active"
                : choice(input.status, [
                    "active",
                    "suspended",
                    "revoked",
                  ] as const);
            const updated = current
              ? (
                  await client.query(
                    "UPDATE public.organization_memberships SET role=$2,status=$3,store_mode=$4,module_mode=$5 WHERE id=$1 RETURNING id",
                    [
                      current.id,
                      proposal.role,
                      status,
                      proposal.storeMode,
                      proposal.moduleMode,
                    ],
                  )
                ).rows[0]
              : (
                  await client.query(
                    "INSERT INTO public.organization_memberships(user_id,organization_id,role,status,store_mode,module_mode) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
                    [
                      userId,
                      orgId,
                      proposal.role,
                      status,
                      proposal.storeMode,
                      proposal.moduleMode,
                    ],
                  )
                ).rows[0];
            await client.query(
              "DELETE FROM public.membership_store_selections WHERE membership_id=$1",
              [updated.id],
            );
            await client.query(
              "DELETE FROM public.membership_module_selections WHERE membership_id=$1",
              [updated.id],
            );
            for (const storeId of proposal.selectedStoreIds)
              await client.query(
                "INSERT INTO public.membership_store_selections VALUES($1,$2)",
                [updated.id, storeId],
              );
            for (const module of proposal.selectedModuleIds)
              await client.query(
                "INSERT INTO public.membership_module_selections VALUES($1,$2)",
                [updated.id, module],
              );
            const final = (
              await client.query(
                "SELECT * FROM public.organization_memberships WHERE id=$1",
                [updated.id],
              )
            ).rows[0];
            result = {
              type: "membership",
              id: final.id,
              previous: Number(current?.revision ?? 0),
              revision: Number(final.revision),
              data: final,
            };
          }
          break;
        }
        case "invitation.staff.create": {
          platform(context);
          input = object(body, [
            ...mutationFields,
            ...staffProposalFields,
            "email",
          ]);
          expectedRevision(0, input.expectedRevision);
          const proposal = await validateStaffProposalWithClient(
            client,
            staffProposal(input),
          );
          const targetEmail = email(input.email);
          const matches = await client.query(
            "SELECT id,is_active,authorization_version FROM public.users WHERE lower(btrim(email))=$1 FOR UPDATE",
            [targetEmail],
          );
          if (
            matches.rowCount &&
            (matches.rowCount > 1 || !matches.rows[0].is_active)
          )
            return forbidden();
          if (matches.rowCount) {
            const userId = Number(matches.rows[0].id);
            await this.requireEnforcedAccount(client, userId);
            if (
              (
                await client.query(
                  "SELECT id FROM public.staff_access_profiles WHERE user_id=$1",
                  [userId],
                )
              ).rowCount
            )
              throw new AccessManagementError(
                409,
                "staff_profile_already_exists",
              );
            if (
              proposal.dbacAccess &&
              (
                await client.query(
                  "SELECT user_id FROM public.dbac_access_grants WHERE user_id=$1",
                  [userId],
                )
              ).rowCount
            )
              throw new AccessManagementError(409, "dbac_grant_already_exists");
          }
          const token = randomBytes(32).toString("base64url");
          const tokenHash = createHash("sha256").update(token).digest("hex");
          const issuerRevision = Number(
            (
              await client.query(
                "SELECT revision FROM public.platform_admin_assignments WHERE user_id=$1",
                [context.userId],
              )
            ).rows[0].revision,
          );
          const final = (
            await client.query(
              `INSERT INTO public.access_invitations(target_kind,organization_id,email,token_hash,issuer_user_id,issuer_context_kind,issuer_revision,target_role,
            staff_profile_kind,staff_brand_mode,staff_brand_keys,staff_module_grants,staff_dbac_access,expires_at)
            VALUES('staff',NULL,$1,$2,$3,'platform',$4,NULL,$5,$6,$7,$8,$9,now()+interval '7 days')
            RETURNING id,email,target_kind,status,expires_at,revision`,
              [
                targetEmail,
                tokenHash,
                context.userId,
                issuerRevision,
                proposal.profileKind,
                proposal.brandMode,
                proposal.brandKeys,
                JSON.stringify(proposal.moduleGrants),
                proposal.dbacAccess,
              ],
            )
          ).rows[0];
          result = {
            type: "invitation",
            id: final.id,
            previous: 0,
            revision: Number(final.revision),
            data: {
              invitation: final,
              invitationToken: token,
              delivery: "manual",
            },
          };
          break;
        }
        case "invitation.create": {
          input = object(body, [...mutationFields, ...proposalFields, "email"]);
          const orgId = uuid(target.organizationId);
          teamAccess(context, orgId);
          const org = await organization(client, orgId);
          expectedRevision(org.revision, input.expectedRevision);
          const proposal = membershipProposal(input);
          const targetEmail = email(input.email);
          const matches = await client.query(
            "SELECT id,is_active FROM public.users WHERE lower(btrim(email))=$1 FOR UPDATE",
            [targetEmail],
          );
          if (
            matches.rowCount &&
            (matches.rowCount > 1 || !matches.rows[0].is_active)
          )
            return forbidden();
          const userId = matches.rowCount
            ? Number(matches.rows[0].id)
            : undefined;
          const permitted = authorizeMembershipRoleChange(context, {
            organizationId: orgId,
            targetUserId: userId,
            currentRole: null,
            nextRole: proposal.role,
          });
          if (!permitted.ok) return forbidden();
          if (
            userId &&
            (
              await client.query(
                "SELECT id FROM public.organization_memberships WHERE organization_id=$1 AND user_id=$2",
                [orgId, userId],
              )
            ).rowCount
          )
            throw new AccessManagementError(409, "membership_already_exists");
          await validateMembershipScopeWithClient(client, orgId, proposal);
          const token = randomBytes(32).toString("base64url");
          const tokenHash = createHash("sha256").update(token).digest("hex");
          const issuerRevision =
            context.kind === "organization"
              ? context.membership.revision
              : Number(
                  (
                    await client.query(
                      "SELECT revision FROM public.platform_admin_assignments WHERE user_id=$1",
                      [context.userId],
                    )
                  ).rows[0].revision,
                );
          const created = (
            await client.query(
              `INSERT INTO public.access_invitations(organization_id,email,token_hash,issuer_user_id,issuer_context_kind,issuer_organization_id,issuer_revision,target_role,store_mode,module_mode,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '7 days') RETURNING id`,
              [
                orgId,
                targetEmail,
                tokenHash,
                context.userId,
                context.kind,
                context.kind === "organization" ? orgId : null,
                issuerRevision,
                proposal.role,
                proposal.storeMode,
                proposal.moduleMode,
              ],
            )
          ).rows[0];
          for (const storeId of proposal.selectedStoreIds)
            await client.query(
              "INSERT INTO public.invitation_store_selections VALUES($1,$2)",
              [created.id, storeId],
            );
          for (const module of proposal.selectedModuleIds)
            await client.query(
              "INSERT INTO public.invitation_module_selections VALUES($1,$2)",
              [created.id, module],
            );
          const final = (
            await client.query(
              "SELECT id,email,target_role,status,expires_at,revision FROM public.access_invitations WHERE id=$1",
              [created.id],
            )
          ).rows[0];
          // A manual delivery token is returned once to the authorized inviter.
          // It is never retained in a table/audit/log and is not enough to accept
          // without the exact target's verified provider identity.
          result = {
            type: "invitation",
            id: final.id,
            previous: 0,
            revision: Number(final.revision),
            data: {
              invitation: final,
              invitationToken: token,
              delivery: "manual",
            },
          };
          break;
        }
        case "invitation.revoke": {
          input = object(body, mutationFields);
          const id = uuid(target.invitationId);
          const row = (
            await client.query(
              "SELECT * FROM public.access_invitations WHERE id=$1 FOR UPDATE",
              [id],
            )
          ).rows[0];
          if (!row)
            throw new AccessManagementError(404, "invitation_not_found");
          if (row.target_kind === "staff") platform(context);
          else {
            teamAccess(context, row.organization_id);
            const permitted = authorizeMembershipRoleChange(context, {
              organizationId: row.organization_id,
              currentRole: row.target_role,
              nextRole: null,
            });
            if (!permitted.ok) return forbidden();
          }
          expectedRevision(row.revision, input.expectedRevision);
          if (row.status !== "pending")
            throw new AccessManagementError(409, "invitation_not_pending");
          const updated = (
            await client.query(
              "UPDATE public.access_invitations SET status='revoked' WHERE id=$1 RETURNING id,status,revision",
              [id],
            )
          ).rows[0];
          result = {
            type: "invitation",
            id,
            previous: Number(row.revision),
            revision: Number(updated.revision),
            data: updated,
          };
          break;
        }
        default:
          return badInput();
      }
      const reason = text(input.reason, 1000);
      const acting = getActingIdentity();
      const impersonated = acting && acting.actor.userId !== context.userId;
      await client.query(
        `INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,actor_context_id,action,target_type,target_id,previous_revision,resulting_revision,reason,details)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          impersonated ? acting.actor.userId : context.userId,
          impersonated ? "platform" : context.kind,
          impersonated ? "platform" : context.contextKey,
          command,
          result.type,
          result.id,
          result.previous || null,
          result.revision || null,
          reason,
          {
            ...(impersonated
              ? {
                  effectiveUserId: context.userId,
                  effectiveContext: context.contextKey,
                }
              : {}),
            changes: Object.fromEntries(
              Object.entries(input).filter(
                ([key]) => key !== "reason" && key !== "expectedRevision",
              ),
            ),
          },
        ],
      );
      return result.data;
    });
  }

  private async requireEnforcedAccount(
    client: PoolClient,
    userId: number,
  ): Promise<void> {
    const account = (
      await client.query(
        "SELECT u.authorization_version,r.state FROM public.users u LEFT JOIN public.authorization_rollout_state r ON r.user_id=u.id WHERE u.id=$1 FOR UPDATE OF u",
        [userId],
      )
    ).rows[0];
    // Existing accounts must complete reviewed translation before new grants.
    // Team administration cannot silently replace unrelated legacy privileges.
    if (
      account?.authorization_version !== 2 ||
      account?.state !== "v2_enforced"
    )
      return forbidden();
  }

  private async requireReplacementAdmin(
    client: PoolClient,
    userId: number,
  ): Promise<void> {
    const target = await client.query(
      "SELECT user_id FROM public.platform_admin_assignments WHERE user_id=$1 AND is_active",
      [userId],
    );
    if (!target.rowCount) return;
    const alternatives = await client.query(
      `SELECT p.user_id FROM public.platform_admin_assignments p JOIN public.users u ON u.id=p.user_id
      JOIN public.authorization_rollout_state r ON r.user_id=u.id WHERE p.is_active AND u.is_active AND u.authorization_version=2 AND r.state='v2_enforced' AND u.id<>$1 FOR UPDATE OF p,u,r`,
      [userId],
    );
    if (!alternatives.rowCount)
      throw new AccessManagementError(409, "last_platform_admin");
  }
}
