import { pool } from "../../config/db";
import type { Pool, PoolClient } from "pg";
import type { IdentityRecord } from "../../repositories/cognitoAuth.repo";
import { AuthError } from "../auth/cognito/errors";
import { isProviderSubject, type Provider } from "../auth/cognito/client";
import { AccessRepository } from "./repository";
import {
  lockAccessManagement,
  requireInvitationIssuerWithClient,
  validateMembershipScopeWithClient,
  validateStaffProposalWithClient,
  type InvitationAuthority,
} from "./management.service";
import type { MembershipProposal, StaffProposal } from "./managementInput";

export type EnrollmentPurpose =
  | "native_signup"
  | "google_login"
  | "native_link";
export type EnrollmentRecord = {
  id: string;
  invitation_id: string | null;
  browser_binding_hash: string;
  issuer: string;
  client_id: string;
  email: string;
  purpose: EnrollmentPurpose;
  provider: Provider;
  provider_subject: string | null;
  status:
    | "pending"
    | "provider_created"
    | "verified"
    | "consumed"
    | "cancelled"
    | "reconciliation_required";
  bound_user_id: string | null;
  bound_session_id: string | null;
  expires_at: Date;
  verified_at: Date | null;
  attempts: number;
  created_at: Date;
};
type Invitation = InvitationAuthority & {
  id: string;
  email: string;
  status: string;
  expires_at: Date;
  store_mode: MembershipProposal["storeMode"];
  module_mode: MembershipProposal["moduleMode"];
  selected_stores: number[];
  selected_modules: string[];
  target_kind: "organization" | "staff";
  staff_profile_kind: StaffProposal["profileKind"] | null;
  staff_brand_mode: StaffProposal["brandMode"] | null;
  staff_brand_keys: string[] | null;
  staff_module_grants: StaffProposal["moduleGrants"] | null;
  staff_dbac_access: StaffProposal["dbacAccess"];
};
const INVITATION_SELECT = `SELECT i.*,
  COALESCE((SELECT jsonb_agg(store_id ORDER BY store_id) FROM public.invitation_store_selections WHERE invitation_id=i.id),'[]') AS selected_stores,
  COALESCE((SELECT jsonb_agg(module_id ORDER BY module_id) FROM public.invitation_module_selections WHERE invitation_id=i.id),'[]') AS selected_modules
  FROM public.access_invitations i`;
const denied = (): never => {
  throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
};
const invalid = (): never => {
  throw new AuthError("INVALID_TRANSACTION", 400);
};
const reconciliation = (): never => {
  throw new AuthError("ENROLLMENT_RECONCILIATION_REQUIRED", 409);
};
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function proposal(invitation: Invitation): MembershipProposal {
  if (
    !invitation.target_role ||
    !invitation.organization_id ||
    invitation.target_kind !== "organization"
  )
    return denied();
  return {
    role: invitation.target_role,
    storeMode: invitation.store_mode,
    moduleMode: invitation.module_mode,
    selectedStoreIds: invitation.selected_stores.map(Number),
    selectedModuleIds: invitation.selected_modules,
  };
}
function staffProposal(invitation: Invitation): StaffProposal {
  if (
    invitation.target_kind !== "staff" ||
    !invitation.staff_profile_kind ||
    !invitation.staff_brand_mode ||
    !invitation.staff_brand_keys ||
    !invitation.staff_module_grants
  )
    return denied();
  return {
    profileKind: invitation.staff_profile_kind,
    brandMode: invitation.staff_brand_mode,
    brandKeys: invitation.staff_brand_keys,
    moduleGrants: invitation.staff_module_grants,
    dbacAccess: invitation.staff_dbac_access,
  };
}
async function validateInvitationScope(
  client: PoolClient,
  invitation: Invitation,
) {
  if (invitation.target_kind === "staff")
    await validateStaffProposalWithClient(client, staffProposal(invitation));
  else
    await validateMembershipScopeWithClient(
      client,
      invitation.organization_id!,
      proposal(invitation),
    );
}
async function invitationWithClient(
  client: PoolClient,
  repository: AccessRepository,
  selector: { id: string } | { hash: string },
): Promise<Invitation> {
  const result = await client.query<Invitation>(
    `${INVITATION_SELECT} WHERE ${"id" in selector ? "i.id=$1::uuid" : "i.token_hash=$1"} FOR UPDATE OF i`,
    ["id" in selector ? selector.id : selector.hash],
  );
  const row = result.rows[0];
  if (
    result.rowCount !== 1 ||
    !row ||
    row.status !== "pending" ||
    row.expires_at.getTime() <= Date.now()
  )
    denied();
  await requireInvitationIssuerWithClient(client, repository, row);
  await validateInvitationScope(client, row);
  return row;
}
async function matchingUsers(client: PoolClient, email: string) {
  return client.query<{
    id: string;
    email: string;
    is_active: boolean;
    auth_policy: string;
    authorization_version: number;
    has_password: boolean;
  }>(
    `SELECT id,email,is_active,auth_policy,authorization_version,password_hash IS NOT NULL AS has_password FROM public.users
    WHERE lower(btrim(email))=$1 ORDER BY id FOR UPDATE`,
    [email],
  );
}
async function requireEnforcedUser(client: PoolClient, userId: string) {
  const result = await client.query(
    `SELECT u.id FROM public.users u JOIN public.authorization_rollout_state r ON r.user_id=u.id
    WHERE u.id=$1 AND u.is_active AND u.auth_policy='cognito' AND u.authorization_version=2 AND r.state='v2_enforced' FOR UPDATE OF u,r`,
    [userId],
  );
  if (result.rowCount !== 1) denied();
}
async function requireNonhistorical(
  client: PoolClient,
  userId: string,
  issuer: string,
  allowNativeSubject?: string,
  allowAnyNative = false,
) {
  const result = await client.query(
    `SELECT u.id FROM public.users u WHERE u.id=$1 AND u.password_hash IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.cognito_migration_accounts c WHERE c.user_id=u.id)
    AND ($4::boolean OR NOT EXISTS (SELECT 1 FROM public.user_auth_identities n WHERE n.user_id=u.id AND n.issuer=$2 AND n.provider='cognito'
      AND ($3::text IS NULL OR n.subject<>$3)))`,
    [userId, issuer, allowNativeSubject ?? null, allowAnyNative],
  );
  if (result.rowCount !== 1) denied();
}
async function activeEnrollment(
  client: PoolClient,
  id: string,
  bindingHash: string,
): Promise<EnrollmentRecord> {
  if (!UUID.test(id) || !/^[a-f0-9]{64}$/.test(bindingHash)) invalid();
  const result = await client.query<EnrollmentRecord>(
    `SELECT * FROM public.access_onboarding_transactions
    WHERE id=$1::uuid AND browser_binding_hash=$2 FOR UPDATE`,
    [id, bindingHash],
  );
  const row = result.rows[0];
  if (
    !row ||
    ["consumed", "cancelled", "reconciliation_required"].includes(row.status) ||
    row.expires_at.getTime() <= Date.now() ||
    row.attempts >= 5
  )
    invalid();
  return row;
}

function requireResumable(row: EnrollmentRecord): EnrollmentRecord {
  if (
    row.status === "reconciliation_required" ||
    row.expires_at.getTime() <= Date.now() ||
    row.attempts >= 5
  )
    reconciliation();
  return row;
}
async function requireLinkSession(
  client: PoolClient,
  record: EnrollmentRecord,
) {
  if (!record.bound_user_id || !record.bound_session_id || record.invitation_id)
    denied();
  const result = await client.query(
    `SELECT s.id FROM public.auth_sessions s JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
    WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND i.issuer=$3 AND i.provider='google'
      AND lower(btrim(i.verified_email))=$4 FOR UPDATE OF s`,
    [
      record.bound_session_id,
      record.bound_user_id,
      record.issuer,
      record.email,
    ],
  );
  if (result.rowCount !== 1) denied();
  await requireEnforcedUser(client, record.bound_user_id!);
  await requireNonhistorical(
    client,
    record.bound_user_id!,
    record.issuer,
    record.provider_subject ?? undefined,
  );
}

async function applyInvitation(
  client: PoolClient,
  repository: AccessRepository,
  invitation: Invitation,
  userId: string,
): Promise<void> {
  await requireEnforcedUser(client, userId);
  await requireInvitationIssuerWithClient(
    client,
    repository,
    invitation,
    Number(userId),
  );
  await validateInvitationScope(client, invitation);
  let targetId: string;
  if (invitation.target_kind === "staff") {
    const staff = staffProposal(invitation);
    const existing = await client.query(
      "SELECT id FROM public.staff_access_profiles WHERE user_id=$1 FOR UPDATE",
      [userId],
    );
    if (existing.rowCount !== 0) throw new AuthError("IDENTITY_CONFLICT", 409);
    if (
      staff.dbacAccess !== null &&
      (
        await client.query(
          "SELECT user_id FROM public.dbac_access_grants WHERE user_id=$1 FOR UPDATE",
          [userId],
        )
      ).rowCount !== 0
    )
      throw new AuthError("IDENTITY_CONFLICT", 409);
    targetId = (
      await client.query<{ id: string }>(
        `INSERT INTO public.staff_access_profiles(user_id,profile_kind,brand_mode,is_active)
      VALUES ($1,$2,$3,true) RETURNING id`,
        [userId, staff.profileKind, staff.brandMode],
      )
    ).rows[0].id;
    for (const brand of staff.brandKeys)
      await client.query(
        "INSERT INTO public.staff_brand_selections(profile_id,brand_key) VALUES ($1,$2)",
        [targetId, brand],
      );
    for (const grant of staff.moduleGrants)
      await client.query(
        "INSERT INTO public.staff_module_grants(profile_id,module_id,action) VALUES ($1,$2,$3)",
        [targetId, grant.moduleId, grant.action],
      );
    if (staff.dbacAccess !== null)
      await client.query(
        "INSERT INTO public.dbac_access_grants(user_id,access_level,granted_by,granted_at) VALUES ($1,$2,$3,clock_timestamp())",
        [userId, staff.dbacAccess, invitation.issuer_user_id],
      );
  } else {
    const existing = await client.query(
      "SELECT id FROM public.organization_memberships WHERE user_id=$1 AND organization_id=$2 FOR UPDATE",
      [userId, invitation.organization_id],
    );
    // A stale invite cannot overwrite or reactivate an existing membership.
    if (existing.rowCount !== 0) throw new AuthError("IDENTITY_CONFLICT", 409);
    targetId = (
      await client.query<{ id: string }>(
        `INSERT INTO public.organization_memberships(user_id,organization_id,role,status,store_mode,module_mode)
      VALUES ($1,$2,$3,'active',$4,$5) RETURNING id`,
        [
          userId,
          invitation.organization_id,
          invitation.target_role,
          invitation.store_mode,
          invitation.module_mode,
        ],
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO public.membership_store_selections(membership_id,store_id) SELECT $1,store_id FROM public.invitation_store_selections WHERE invitation_id=$2`,
      [targetId, invitation.id],
    );
    await client.query(
      `INSERT INTO public.membership_module_selections(membership_id,module_id) SELECT $1,module_id FROM public.invitation_module_selections WHERE invitation_id=$2`,
      [targetId, invitation.id],
    );
  }
  const consumed = await client.query(
    `UPDATE public.access_invitations SET status='accepted',consumed_at=clock_timestamp(),consumed_by=$2
    WHERE id=$1 AND status='pending' AND expires_at>clock_timestamp()`,
    [invitation.id, userId],
  );
  if (consumed.rowCount !== 1) denied();
  await client.query(
    `INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,action,target_type,target_id,reason,details)
    VALUES ($1,'system','invitation.accept','invitation',$2,'Verified recipient accepted an authorized invitation',jsonb_build_object('targetKind',$3::text,'targetId',$4::text))`,
    [userId, invitation.id, invitation.target_kind, targetId],
  );
}

/** Called only after signed token + mailbox proof and native EMAIL_OTP checks.
 * The enclosing auth transaction MUST create the matching session or rollback. */
export async function resolveEnrollmentIdentityWithClient(
  client: PoolClient,
  db: Pool,
  input: {
    onboardingId: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
    provider: Provider;
    subject: string;
    email: string;
  },
): Promise<IdentityRecord> {
  await lockAccessManagement(client);
  const repository = new AccessRepository(db);
  const record = await activeEnrollment(
    client,
    input.onboardingId,
    input.bindingHash,
  );
  if (
    record.issuer !== input.issuer ||
    record.client_id !== input.clientId ||
    record.provider !== input.provider ||
    record.email !== input.email ||
    !input.subject ||
    input.subject.length > 320
  )
    denied();
  if (
    input.provider === "cognito"
      ? record.status !== "verified" ||
        record.provider_subject !== input.subject
      : record.purpose !== "google_login" ||
        record.status !== "pending" ||
        record.provider_subject !== null
  )
    denied();
  const invitation =
    record.purpose === "native_link"
      ? null
      : await invitationWithClient(client, repository, {
          id: record.invitation_id!,
        });
  if (invitation && invitation.email !== input.email) denied();
  const matches = await matchingUsers(client, input.email);
  if (matches.rowCount !== 0 && matches.rowCount !== 1) denied();
  let userId = matches.rows[0] ? String(matches.rows[0].id) : undefined;
  if (userId) {
    if (!matches.rows[0].is_active) denied();
    await requireEnforcedUser(client, userId);
    // Existing historical users accept invitations after ordinary login, never
    // through a new-profile path that could preempt password migration.
    await requireNonhistorical(
      client,
      userId,
      input.issuer,
      input.provider === "cognito" ? input.subject : undefined,
      input.provider === "google",
    );
    if (record.purpose === "native_link" && record.bound_user_id !== userId)
      denied();
  } else {
    if (record.purpose === "native_link") denied();
    const created = await client.query<{ id: string }>(
      `INSERT INTO public.users(email,password_hash,role,is_active,auth_policy,franchisee_id)
      VALUES ($1,NULL,'viewer',true,'cognito',NULL) RETURNING id`,
      [input.email],
    );
    userId = String(created.rows[0].id);
    await client.query(
      "INSERT INTO public.authorization_rollout_state(user_id,state,enforced_at) VALUES ($1,'v2_enforced',clock_timestamp())",
      [userId],
    );
  }
  if (record.purpose === "native_link")
    await requireLinkSession(client, record);
  await client.query(
    `INSERT INTO public.user_auth_identities(user_id,issuer,subject,provider,verified_email) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [userId, input.issuer, input.subject, input.provider, input.email],
  );
  const found = await client.query<IdentityRecord>(
    `SELECT i.*,u.email,u.is_active,u.auth_policy FROM public.user_auth_identities i JOIN public.users u ON u.id=i.user_id
    WHERE i.issuer=$1 AND i.subject=$2`,
    [input.issuer, input.subject],
  );
  const identity = found.rows[0];
  if (
    !identity ||
    identity.user_id !== userId ||
    identity.provider !== input.provider
  )
    throw new AuthError("IDENTITY_CONFLICT", 409);
  if (invitation) await applyInvitation(client, repository, invitation, userId);
  if (input.provider === "google")
    await client.query(
      `UPDATE public.access_onboarding_transactions
    SET status='verified',provider_subject=$2,verified_at=clock_timestamp() WHERE id=$1`,
      [record.id, input.subject],
    );
  await client.query(
    "UPDATE public.access_onboarding_transactions SET status='consumed',consumed_at=clock_timestamp() WHERE id=$1",
    [record.id],
  );
  await client.query(
    `INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,action,target_type,target_id,reason)
    VALUES ($1,'system','enrollment.accept','enrollment',$2,'Verified provider identity completed browser-bound enrollment')`,
    [userId, record.id],
  );
  return identity;
}

export class EnrollmentRepository {
  private readonly access: AccessRepository;
  constructor(private readonly db: Pool = pool) {
    this.access = new AccessRepository(db);
  }
  async canCreatePassword(userId: number, issuer: string): Promise<boolean> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return false;
    const result = await this.db.query(
      `SELECT u.id FROM public.users u JOIN public.authorization_rollout_state r ON r.user_id=u.id
      WHERE u.id=$1 AND u.is_active AND u.auth_policy='cognito' AND u.authorization_version=2 AND r.state='v2_enforced' AND u.password_hash IS NULL
        AND (SELECT count(*) FROM public.users other WHERE lower(btrim(other.email))=lower(btrim(u.email)))=1
        AND EXISTS (SELECT 1 FROM public.user_auth_identities g WHERE g.user_id=u.id AND g.issuer=$2 AND g.provider='google')
        AND NOT EXISTS (SELECT 1 FROM public.user_auth_identities n WHERE n.user_id=u.id AND n.issuer=$2 AND n.provider='cognito')
        AND NOT EXISTS (SELECT 1 FROM public.cognito_migration_accounts c WHERE c.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM public.access_onboarding_transactions t WHERE t.issuer=$2 AND t.email=lower(btrim(u.email))
          AND t.provider='cognito' AND t.status IN ('pending','provider_created','verified','reconciliation_required'))`,
      [userId, issuer],
    );
    return result.rowCount === 1;
  }
  private async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='2s'");
      await client.query("SET LOCAL statement_timeout='10s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
      await lockAccessManagement(client);
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  async inspect(
    tokenHash: string,
  ): Promise<{ email: string; existingAccount: boolean }> {
    return this.transaction(async (client) => {
      const invitation = await invitationWithClient(client, this.access, {
        hash: tokenHash,
      });
      const users = await matchingUsers(client, invitation.email);
      if (users.rowCount! > 1 || users.rows.some((user) => !user.is_active))
        denied();
      return { email: invitation.email, existingAccount: users.rowCount === 1 };
    });
  }
  async create(input: {
    id?: string;
    tokenHash: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
    purpose: "native_signup" | "google_login";
  }): Promise<EnrollmentRecord> {
    return this.transaction(async (client) => {
      const invitation = await invitationWithClient(client, this.access, {
        hash: input.tokenHash,
      });
      if ((await matchingUsers(client, invitation.email)).rowCount !== 0)
        denied();
      if (input.id && !UUID.test(input.id)) invalid();
      const existing = await client.query<EnrollmentRecord>(
        `SELECT * FROM public.access_onboarding_transactions
        WHERE issuer=$1 AND client_id=$2 AND email=$3
          AND status IN ('pending','provider_created','verified','reconciliation_required')
          AND (provider='cognito' AND $4='native_signup' OR invitation_id=$5 AND purpose=$4 AND browser_binding_hash=$6)
        ORDER BY created_at DESC FOR UPDATE`,
        [
          input.issuer,
          input.clientId,
          invitation.email,
          input.purpose,
          invitation.id,
          input.bindingHash,
        ],
      );
      if (existing.rowCount) {
        const previous = existing.rows[0];
        if (
          existing.rowCount !== 1 ||
          previous.invitation_id !== invitation.id ||
          previous.purpose !== input.purpose ||
          previous.browser_binding_hash !== input.bindingHash
        )
          reconciliation();
        return requireResumable(previous);
      }
      const result = await client.query<EnrollmentRecord>(
        `INSERT INTO public.access_onboarding_transactions
        (invitation_id,browser_binding_hash,issuer,client_id,email,purpose,provider,expires_at,id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,LEAST($8,clock_timestamp()+interval '20 minutes'),COALESCE($9::uuid,gen_random_uuid())) RETURNING *`,
        [
          invitation.id,
          input.bindingHash,
          input.issuer,
          input.clientId,
          invitation.email,
          input.purpose,
          input.purpose === "google_login" ? "google" : "cognito",
          invitation.expires_at,
          input.id ?? null,
        ],
      );
      return result.rows[0];
    });
  }
  async createNativeLink(input: {
    id?: string;
    sessionHash: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
  }): Promise<EnrollmentRecord> {
    return this.transaction(async (client) => {
      const session = await client.query<{
        id: string;
        user_id: string;
        email: string;
      }>(
        `SELECT s.id,s.user_id,lower(btrim(u.email)) AS email FROM public.auth_sessions s
        JOIN public.users u ON u.id=s.user_id JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND s.created_at>clock_timestamp()-interval '10 minutes'
          AND i.provider='google' AND i.issuer=$2 AND lower(btrim(i.verified_email))=lower(btrim(u.email)) FOR UPDATE OF s,u`,
        [input.sessionHash, input.issuer],
      );
      const row = session.rows[0];
      if (!row) throw new AuthError("REAUTH_REQUIRED", 403);
      if ((await matchingUsers(client, row.email)).rowCount !== 1) denied();
      await requireEnforcedUser(client, row.user_id);
      await requireNonhistorical(client, row.user_id, input.issuer);
      if (input.id && !UUID.test(input.id)) invalid();
      const existing = await client.query<EnrollmentRecord>(
        `SELECT * FROM public.access_onboarding_transactions WHERE issuer=$1 AND client_id=$2 AND email=$3
        AND provider='cognito' AND status IN ('pending','provider_created','verified','reconciliation_required') FOR UPDATE`,
        [input.issuer, input.clientId, row.email],
      );
      if (existing.rowCount) {
        const previous = existing.rows[0];
        if (
          existing.rowCount !== 1 ||
          previous.purpose !== "native_link" ||
          previous.bound_session_id !== row.id ||
          previous.bound_user_id !== row.user_id ||
          previous.browser_binding_hash !== input.bindingHash
        )
          reconciliation();
        return requireResumable(previous);
      }
      return (
        await client.query<EnrollmentRecord>(
          `INSERT INTO public.access_onboarding_transactions
        (browser_binding_hash,issuer,client_id,email,purpose,provider,bound_user_id,bound_session_id,expires_at,id)
        VALUES ($1,$2,$3,$4,'native_link','cognito',$5,$6,clock_timestamp()+interval '20 minutes',COALESCE($7::uuid,gen_random_uuid())) RETURNING *`,
          [
            input.bindingHash,
            input.issuer,
            input.clientId,
            row.email,
            row.user_id,
            row.id,
            input.id ?? null,
          ],
        )
      ).rows[0];
    });
  }
  async state(input: {
    id: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
    sessionHash?: string;
  }): Promise<EnrollmentRecord> {
    if (!UUID.test(input.id) || !/^[a-f0-9]{64}$/.test(input.bindingHash))
      invalid();
    return this.transaction(async (client) => {
      const result = await client.query<EnrollmentRecord>(
        `SELECT * FROM public.access_onboarding_transactions WHERE id=$1::uuid AND browser_binding_hash=$2 AND issuer=$3 AND client_id=$4 FOR UPDATE`,
        [input.id, input.bindingHash, input.issuer, input.clientId],
      );
      const row = result.rows[0];
      if (!row || row.status === "cancelled") invalid();
      if (row.status === "consumed") {
        if (!input.sessionHash || !/^[a-f0-9]{64}$/.test(input.sessionHash))
          throw new AuthError("REAUTH_REQUIRED", 403);
        const completed = await client.query(
          `SELECT u.id FROM public.user_auth_identities original
          JOIN public.users u ON u.id=original.user_id
          JOIN public.authorization_rollout_state r ON r.user_id=u.id
          JOIN public.auth_sessions s ON s.user_id=u.id
          JOIN public.user_auth_identities current_identity ON current_identity.id=s.identity_id AND current_identity.user_id=u.id
          WHERE original.issuer=$1 AND original.subject=$2 AND original.provider=$3 AND lower(btrim(original.verified_email))=$4
          AND lower(btrim(u.email))=$4 AND u.is_active AND u.auth_policy='cognito' AND u.authorization_version=2 AND r.state='v2_enforced'
          AND (SELECT count(*) FROM public.users other WHERE lower(btrim(other.email))=$4)=1
          AND s.token_hash=$5 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND s.created_at>clock_timestamp()-interval '10 minutes'
          AND current_identity.issuer=$1 AND lower(btrim(current_identity.verified_email))=$4
          AND (($6::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM public.access_invitations i WHERE i.id=$6 AND i.status='accepted' AND i.consumed_by=u.id))
            OR ($6::uuid IS NULL AND $7='native_link' AND u.id=$8))`,
          [
            row.issuer,
            row.provider_subject,
            row.provider,
            row.email,
            input.sessionHash,
            row.invitation_id,
            row.purpose,
            row.bound_user_id,
          ],
        );
        if (completed.rowCount !== 1)
          throw new AuthError("REAUTH_REQUIRED", 403);
        return row;
      }
      if (row.purpose === "native_link") await requireLinkSession(client, row);
      else
        await invitationWithClient(client, this.access, {
          id: row.invitation_id!,
        });
      return row;
    });
  }
  async providerCreated(
    id: string,
    bindingHash: string,
    subject: string,
  ): Promise<void> {
    if (!isProviderSubject(subject)) invalid();
    await this.transaction(async (client) => {
      const row = await activeEnrollment(client, id, bindingHash);
      if (
        row.status !== "pending" ||
        row.provider !== "cognito" ||
        row.provider_subject
      )
        invalid();
      await client.query(
        "UPDATE public.access_onboarding_transactions SET status='provider_created',provider_subject=$2 WHERE id=$1",
        [id, subject],
      );
    });
  }
  async failProviderCreation(
    id: string,
    bindingHash: string,
    certainlyUncreated: boolean,
  ): Promise<void> {
    await this.transaction(async (client) => {
      const row = await activeEnrollment(client, id, bindingHash);
      if (row.status !== "pending") invalid();
      await client.query(
        "UPDATE public.access_onboarding_transactions SET status=$2 WHERE id=$1",
        [id, certainlyUncreated ? "cancelled" : "reconciliation_required"],
      );
    });
  }
  async confirm(
    id: string,
    bindingHash: string,
    confirm: (email: string) => Promise<void>,
  ): Promise<void> {
    const outcome = await this.transaction(async (client) => {
      const row = await activeEnrollment(client, id, bindingHash);
      if (
        row.provider !== "cognito" ||
        !["provider_created", "verified"].includes(row.status)
      )
        invalid();
      if (row.purpose === "native_link") await requireLinkSession(client, row);
      else
        await invitationWithClient(client, this.access, {
          id: row.invitation_id!,
        });
      // A lost successful response may be retried by this same bound browser.
      // This only acknowledges confirmation; password and EMAIL_OTP still follow.
      if (row.status === "verified") return null;
      try {
        await confirm(row.email);
      } catch (error) {
        if (!(error instanceof AuthError) || error.code !== "INVALID_CODE") {
          await client.query(
            "UPDATE public.access_onboarding_transactions SET status='reconciliation_required' WHERE id=$1",
            [id],
          );
          return new AuthError("ENROLLMENT_RECONCILIATION_REQUIRED", 409);
        }
        await client.query(
          `UPDATE public.access_onboarding_transactions SET attempts=attempts+1,
          status=CASE WHEN attempts+1>=5 THEN 'reconciliation_required' ELSE status END WHERE id=$1`,
          [id],
        );
        return error;
      }
      await client.query(
        "UPDATE public.access_onboarding_transactions SET status='verified',verified_at=clock_timestamp() WHERE id=$1",
        [id],
      );
      return null;
    });
    if (outcome) throw outcome;
  }
  async forLogin(input: {
    id: string;
    bindingHash: string;
    issuer: string;
    clientId: string;
    provider: Provider;
  }): Promise<EnrollmentRecord> {
    return this.transaction(async (client) => {
      const row = await activeEnrollment(client, input.id, input.bindingHash);
      if (
        row.issuer !== input.issuer ||
        row.client_id !== input.clientId ||
        row.provider !== input.provider ||
        row.status !== (input.provider === "cognito" ? "verified" : "pending")
      )
        invalid();
      if (row.purpose === "native_link") await requireLinkSession(client, row);
      else
        await invitationWithClient(client, this.access, {
          id: row.invitation_id!,
        });
      return row;
    });
  }
  async acceptExisting(input: {
    tokenHash: string;
    sessionHash: string;
    issuer: string;
  }): Promise<void> {
    await this.transaction(async (client) => {
      const invitation = await invitationWithClient(client, this.access, {
        hash: input.tokenHash,
      });
      const session = await client.query<{ user_id: string }>(
        `SELECT s.user_id FROM public.auth_sessions s
        JOIN public.users u ON u.id=s.user_id JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND s.created_at>clock_timestamp()-interval '10 minutes'
          AND i.issuer=$2 AND lower(btrim(i.verified_email))=$3 AND lower(btrim(u.email))=$3 FOR UPDATE OF s,u`,
        [input.sessionHash, input.issuer, invitation.email],
      );
      const userId = session.rows[0]?.user_id;
      if (!userId) throw new AuthError("REAUTH_REQUIRED", 403);
      if ((await matchingUsers(client, invitation.email)).rowCount !== 1)
        denied();
      await applyInvitation(client, this.access, invitation, userId);
    });
  }
}
