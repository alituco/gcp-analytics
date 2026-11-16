import { ACCESS_MANIFEST } from "./manifest";
import { Pool, type PoolClient } from "pg";
import {
  BackfillError,
  backfillHash,
  canonicalJson,
  parseBackfillManifest,
  parseBackfillTarget,
  type BackfillManifest,
  type BackfillTarget,
} from "./backfillInput";

const ACCESS_TABLES = [
  "authorization_rollout_state",
  "access_organizations",
  "organization_memberships",
  "membership_store_selections",
  "membership_module_selections",
  "organization_module_approvals",
  "brand_module_settings",
  "brand_module_approvals",
  "staff_access_profiles",
  "staff_brand_selections",
  "staff_module_grants",
  "platform_admin_assignments",
  "store_access_revisions",
  "store_ownership_periods",
] as const;
const PROTECTED_TABLES = [
  "users",
  "user_auth_identities",
  "auth_sessions",
  "cognito_migration_accounts",
  "dbac_access_grants",
  "franchisees",
  "stores",
  "franchisee_store_access",
  "brands",
] as const;
type AccountFacts = {
  userId: number;
  email: string;
  isActive: boolean;
  accessRevision: number;
  authorizationVersion: number;
  legacyRole: string;
  legacyFranchiseeId: number | null;
  dbac: "read" | "manage" | null;
  sourceFactsHash: string;
};
type GroupFacts = {
  legacyFranchiseeId: number;
  name: string;
  isActive: boolean;
  sourceFactsHash: string;
  ownedStoreIds: number[];
  visibleStoreIds: number[];
};
type StoreFacts = {
  storeId: number;
  brandKey: string;
  storeKey: string;
  ownerFranchiseeId: number | null;
  ownershipRevision: number;
  isActive: boolean;
};
export type BackfillSnapshot = {
  accounts: AccountFacts[];
  groups: GroupFacts[];
  stores: StoreFacts[];
  accessState: Record<string, Record<string, unknown>[]>;
  unsupportedGrantUserIds: number[];
  authIssuers: string[];
  brands: string[];
  stateHash: string;
};
export type BackfillPreview = {
  status: "review_required";
  manifestHash: string;
  reviewHash: string;
  before: BackfillSnapshot;
  after: {
    accounts: BackfillManifest["accounts"];
    organizations: BackfillManifest["groups"];
    ownership: BackfillManifest["ownership"];
  };
  changes: string[];
};
export type BackfillResult = {
  status: "applied" | "already_applied";
  manifestHash: string;
  reviewHash: string;
  auditId: string;
};
function deny(code: string): never {
  throw new BackfillError(code);
}
function num(v: unknown): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) return deny("INVALID_SOURCE_ID");
  return n;
}

/** Uses explicit connection fields so URL SSL/options cannot override the exact target or TLS checks. */
export function createBackfillPool(
  connectionString: string,
  expected: BackfillTarget,
): Pool {
  const target = parseBackfillTarget(expected);
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return deny("INVALID_DATABASE_URL");
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.search ||
    url.hash ||
    url.hostname !== target.host ||
    Number(url.port || 5432) !== target.port ||
    decodeURIComponent(url.pathname.slice(1)) !== target.database ||
    decodeURIComponent(url.username) !== target.user
  )
    return deny("DATABASE_TARGET_MISMATCH");
  const local = ["127.0.0.1", "localhost"].includes(target.host);
  if (
    local &&
    (process.env.ACCESS_TEST_ALLOW_WRITES !== "access-test" ||
      process.env.ACCESS_TEST_DATABASE_HOST !== target.host ||
      !/^access_(?:v2_|test)[a-z0-9_]*$/.test(target.database))
  )
    return deny("LOCAL_DATABASE_GUARD_REQUIRED");
  return new Pool({
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.user,
    password: decodeURIComponent(url.password),
    ssl: local ? false : { rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
    application_name: "access-reviewed-backfill",
  });
}
function assertPoolTarget(db: Pool, target: BackfillTarget) {
  const options = db.options;
  const url = options.connectionString
    ? new URL(options.connectionString)
    : null;
  if (
    url &&
    (url.search ||
      url.hash ||
      !["postgres:", "postgresql:"].includes(url.protocol))
  )
    deny("DATABASE_TARGET_MISMATCH");
  const actual = {
    host: url?.hostname ?? options.host,
    port: Number(url?.port || options.port || 5432),
    database: url
      ? decodeURIComponent(url.pathname.slice(1))
      : options.database,
    user: url ? decodeURIComponent(url.username) : options.user,
  };
  if (
    actual.host !== target.host ||
    actual.port !== target.port ||
    actual.database !== target.database ||
    actual.user !== target.user
  )
    deny("DATABASE_TARGET_MISMATCH");
}
function matchingTarget(manifest: BackfillManifest, target: BackfillTarget) {
  if (
    canonicalJson(manifest.target) !==
    canonicalJson(parseBackfillTarget(target))
  )
    deny("REVIEW_TARGET_MISMATCH");
}
async function databaseTarget(client: PoolClient, target: BackfillTarget) {
  const row = (
    await client.query(
      "SELECT current_database() AS database,current_user AS username",
    )
  ).rows[0];
  if (row.database !== target.database || row.username !== target.user)
    deny("DATABASE_TARGET_MISMATCH");
}
async function snapshot(client: PoolClient): Promise<BackfillSnapshot> {
  const accounts = (
    await client.query(`SELECT u.id,u.email,u.is_active,u.access_revision,u.authorization_version,u.role,u.franchisee_id,d.access_level,
 encode(sha256(convert_to(jsonb_build_object(
 'account',to_jsonb(u)-ARRAY['authorization_version','access_revision','is_active','updated_at'],
 'identities',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.user_auth_identities i WHERE i.user_id=u.id),'[]'),
 'migration',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.migration_id) FROM public.cognito_migration_accounts m WHERE m.user_id=u.id),'[]'),
 'dbac',to_jsonb(d))::text,'UTF8')),'hex') AS source_facts_hash
 FROM public.users u LEFT JOIN public.dbac_access_grants d ON d.user_id=u.id ORDER BY u.id`)
  ).rows.map((r) => ({
    userId: num(r.id),
    email: String(r.email).trim().toLowerCase(),
    isActive: r.is_active === true,
    accessRevision: num(r.access_revision),
    authorizationVersion: num(r.authorization_version),
    legacyRole: String(r.role),
    legacyFranchiseeId: r.franchisee_id === null ? null : num(r.franchisee_id),
    dbac: r.access_level ?? null,
    sourceFactsHash: r.source_facts_hash,
  }));
  const groups = (
    await client.query(`SELECT f.id,f.name,f.is_active,encode(sha256(convert_to(jsonb_build_object('group',to_jsonb(f),'visibility',COALESCE((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.store_id) FROM public.franchisee_store_access v WHERE v.franchisee_id=f.id),'[]'))::text,'UTF8')),'hex') AS source_facts_hash,
 COALESCE((SELECT jsonb_agg(s.id ORDER BY s.id) FROM public.stores s WHERE s.owner_franchisee_id=f.id),'[]') AS owned,
 COALESCE((SELECT jsonb_agg(v.store_id ORDER BY v.store_id) FROM public.franchisee_store_access v WHERE v.franchisee_id=f.id AND (v.expires_at IS NULL OR v.expires_at>now())),'[]') AS visible
 FROM public.franchisees f ORDER BY f.id`)
  ).rows.map((r) => ({
    legacyFranchiseeId: num(r.id),
    name: r.name,
    isActive: r.is_active === true,
    sourceFactsHash: r.source_facts_hash,
    ownedStoreIds: r.owned.map(num),
    visibleStoreIds: r.visible.map(num),
  }));
  const stores = (
    await client.query(
      "SELECT s.id,s.brand_key,s.store_key,s.owner_franchisee_id,s.is_active,COALESCE(r.revision,0) AS revision FROM public.stores s LEFT JOIN public.store_access_revisions r ON r.store_id=s.id ORDER BY s.id",
    )
  ).rows.map((r) => ({
    storeId: num(r.id),
    brandKey: r.brand_key,
    storeKey: r.store_key,
    ownerFranchiseeId:
      r.owner_franchisee_id === null ? null : num(r.owner_franchisee_id),
    ownershipRevision: num(r.revision),
    isActive: r.is_active === true,
  }));
  const accessState: BackfillSnapshot["accessState"] = {};
  for (const table of ACCESS_TABLES)
    accessState[table] = (
      await client.query(
        `SELECT to_jsonb(t) AS data FROM public.${table} t ORDER BY to_jsonb(t)::text`,
      )
    ).rows.map((r) => r.data);
  const extra = (
    await client.query(
      "SELECT to_regclass('recipe_catalog.access_grants') AS relation",
    )
  ).rows[0].relation;
  const unsupportedGrantUserIds = extra
    ? (
        await client.query(
          "SELECT DISTINCT user_id FROM recipe_catalog.access_grants ORDER BY user_id",
        )
      ).rows.map((r) => num(r.user_id))
    : [];
  const authIssuers = (
    await client.query(
      "SELECT issuer FROM public.user_auth_identities UNION SELECT issuer FROM public.cognito_migration_accounts ORDER BY issuer",
    )
  ).rows.map((r) => String(r.issuer));
  const brands = (
    await client.query("SELECT brand_key FROM public.brands ORDER BY brand_key")
  ).rows.map((r) => String(r.brand_key));
  const state = {
    accounts,
    groups,
    stores,
    accessState,
    unsupportedGrantUserIds,
    authIssuers,
    brands,
  };
  return { ...state, stateHash: backfillHash(state) };
}

/** Sessions are protected transactionally, but normal refresh/logout activity must not stale a permission review. */
async function protectedStateHash(
  client: PoolClient,
  state: BackfillSnapshot,
): Promise<string> {
  const sessions = (
    await client.query(`SELECT encode(sha256(convert_to(
      COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]')::text,'UTF8')),'hex') AS digest
      FROM public.auth_sessions s`)
  ).rows[0].digest;
  return backfillHash({
    accounts: state.accounts.map((a) => [a.userId, a.sourceFactsHash]),
    sessions,
  });
}
function accountIds(manifest: BackfillManifest) {
  return manifest.accounts.map((a) => a.userId);
}
function validateCoverage(manifest: BackfillManifest, state: BackfillSnapshot) {
  if (
    state.authIssuers.some((issuer) => issuer !== manifest.target.cognitoIssuer)
  )
    deny("AUTH_POOL_TARGET_MISMATCH");
  const ids = new Set(accountIds(manifest));
  if (
    manifest.mode === "initial" &&
    state.accounts.some((a) => a.isActive && !ids.has(a.userId))
  )
    deny("UNMAPPED_ACTIVE_ACCOUNT");
  if (
    manifest.mode === "initial" &&
    state.unsupportedGrantUserIds.some((id) =>
      state.accounts.some((a) => a.userId === id && a.isActive),
    )
  )
    deny("UNTRANSLATED_LEGACY_RECIPE_GRANTS");
}
function validateBefore(manifest: BackfillManifest, state: BackfillSnapshot) {
  validateCoverage(manifest, state);
  const actor = state.accounts.find((a) => a.userId === manifest.actorUserId);
  const activePlatform = state.accessState.platform_admin_assignments.some(
    (p) => num(p.user_id) === actor?.userId && p.is_active === true,
  );
  if (
    !actor?.isActive ||
    !(
      activePlatform ||
      (actor.authorizationVersion === 1 && actor.legacyRole === "admin")
    )
  )
    deny("ROLLOUT_ACTOR_NOT_AUTHORIZED");
  const actorRollout = state.accessState.authorization_rollout_state.find(
    (r) => num(r.user_id) === actor.userId,
  );
  if (actorRollout?.state === "blocked") deny("ROLLOUT_ACTOR_BLOCKED");
  for (const account of manifest.accounts) {
    const current = state.accounts.find((a) => a.userId === account.userId);
    const e = account.expected;
    const destination = account.target;
    if (
      !current ||
      current.email !== e.email ||
      current.isActive !== e.isActive ||
      current.accessRevision !== e.accessRevision ||
      current.authorizationVersion !== e.authorizationVersion ||
      current.sourceFactsHash !== e.sourceFactsHash ||
      current.dbac !== e.dbac
    )
      deny("ACCOUNT_SOURCE_FACTS_CHANGED");
    if (state.accounts.filter((a) => a.email === current.email).length !== 1)
      deny("AMBIGUOUS_ACCOUNT_EMAIL");
    if (manifest.mode === "block") {
      if (current.authorizationVersion !== 2) deny("BLOCK_REQUIRES_V2_ACCOUNT");
      continue;
    }
    if (
      destination.kind === "staff" &&
      (destination.brandKeys.some((brand) => !state.brands.includes(brand)) ||
        state.accessState.staff_access_profiles.some(
          (p) => p.id === destination.profileId,
        ))
    )
      deny("STAFF_TARGET_CONFLICT");
    if (
      destination.kind === "membership" &&
      state.accessState.organization_memberships.some(
        (m) => m.id === destination.membershipId,
      )
    )
      deny("MEMBERSHIP_TARGET_CONFLICT");
    if (destination.kind !== "disable" && !current.isActive)
      deny("CANNOT_REACTIVATE_INACTIVE_ACCOUNT");
    if (
      current.authorizationVersion !== 1 ||
      state.accessState.authorization_rollout_state.some(
        (r) => num(r.user_id) === current.userId && r.state !== "legacy",
      )
    )
      deny("EXISTING_V2_ACCOUNT_CONFLICT");
    if (
      [
        "platform_admin_assignments",
        "staff_access_profiles",
        "organization_memberships",
      ].some((t) =>
        state.accessState[t].some((r) => num(r.user_id) === current.userId),
      )
    )
      deny("EXISTING_AUTHORITY_OR_REVOCATION");
  }
  if (manifest.mode === "block") return;
  const classified = new Set(manifest.groups.map((g) => g.legacyFranchiseeId));
  const referenced = new Set(
    [
      ...state.accounts.map((a) => a.legacyFranchiseeId),
      ...state.stores.map((s) => s.ownerFranchiseeId),
      ...state.groups
        .filter((g) => g.visibleStoreIds.length)
        .map((g) => g.legacyFranchiseeId),
    ].filter((id): id is number => id !== null),
  );
  if ([...referenced].some((id) => !classified.has(id)))
    deny("UNCLASSIFIED_LEGACY_GROUP");
  for (const group of manifest.groups) {
    const current = state.groups.find(
      (g) => g.legacyFranchiseeId === group.legacyFranchiseeId,
    );
    if (
      !current ||
      current.name !== group.expectedName ||
      current.sourceFactsHash !== group.sourceFactsHash
    )
      deny("GROUP_SOURCE_FACTS_CHANGED");
    if (group.classification === "business" && !current.isActive)
      deny("INACTIVE_BUSINESS_SOURCE");
    if (
      group.organizationId &&
      state.accessState.access_organizations.some(
        (o) =>
          o.id === group.organizationId ||
          num(o.legacy_franchisee_id) === group.legacyFranchiseeId,
      )
    )
      deny("EXISTING_ORGANIZATION_CONFLICT");
  }
  const businesses = manifest.groups.filter(
    (g) => g.classification === "business",
  );
  // Historical manifests may describe previous franchisee approvals, but a
  // backfill must never publish a module globally. Configure brand availability
  // explicitly first; the reviewed source snapshot fences concurrent changes.
  for (const group of businesses) {
    for (const approval of group.approvals) {
      if (
        !state.accessState.brand_module_approvals.some(
          (row) =>
            row.enabled === true &&
            row.brand_key === approval.brandKey &&
            row.module_id === approval.moduleId,
        )
      )
        deny("BRAND_MODULE_NOT_ENABLED");
    }
  }
  for (const ownership of manifest.ownership) {
    const store = state.stores.find((s) => s.storeId === ownership.storeId);
    if (
      !store ||
      store.brandKey !== ownership.expected.brandKey ||
      store.storeKey !== ownership.expected.storeKey ||
      store.ownerFranchiseeId !== ownership.expected.ownerFranchiseeId ||
      store.ownershipRevision !== ownership.expected.ownershipRevision
    )
      deny("STORE_SOURCE_FACTS_CHANGED");
    if (!businesses.some((g) => g.organizationId === ownership.organizationId))
      deny("OWNERSHIP_REQUIRES_CLASSIFIED_BUSINESS");
    if (
      state.accessState.store_ownership_periods.some(
        (p) => num(p.store_id) === ownership.storeId,
      )
    )
      deny("EXISTING_OWNERSHIP_CONFLICT");
  }
  for (const storeId of new Set(manifest.ownership.map((o) => o.storeId))) {
    const periods = manifest.ownership.filter((o) => o.storeId === storeId);
    if (periods.filter((p) => p.isCurrent).length !== 1)
      deny("ONE_VERIFIED_CURRENT_OWNER_REQUIRED");
    const known = periods.filter((p) => p.startDate !== null);
    for (let i = 0; i < known.length; i++)
      for (let j = i + 1; j < known.length; j++)
        if (
          known[i].startDate! < (known[j].endDateExclusive ?? "9999-12-31") &&
          known[j].startDate! < (known[i].endDateExclusive ?? "9999-12-31")
        )
          deny("OVERLAPPING_OWNERSHIP_EVIDENCE");
  }
  for (const account of manifest.accounts) {
    const target = account.target;
    if (target.kind !== "membership") continue;
    const business = businesses.find(
      (g) => g.organizationId === target.organizationId,
    );
    if (!business || !business.approvals.length)
      deny("MEMBERSHIP_BUSINESS_APPROVALS_REQUIRED");
    const periods = manifest.ownership.filter(
      (o) => o.organizationId === target.organizationId,
    );
    const stores =
      target.storeMode === "selected"
        ? target.storeIds
        : [...new Set(periods.map((o) => o.storeId))];
    if (
      !stores.length ||
      stores.some((id) => !periods.some((o) => o.storeId === id))
    )
      deny("MEMBERSHIP_OWNERSHIP_EVIDENCE_REQUIRED");
    const modules =
      target.moduleMode === "selected"
        ? target.moduleIds
        : [...new Set(business.approvals.map((a) => a.moduleId))];
    if (
      modules.some(
        (module) =>
          !business.approvals.some(
            (a) =>
              a.moduleId === module &&
              stores.some((id) =>
                periods.some(
                  (o) => o.storeId === id && o.expected.brandKey === a.brandKey,
                ),
              ),
          ),
      )
    )
      deny("MEMBERSHIP_MODULE_APPROVAL_REQUIRED");
  }
}
function preview(
  manifest: BackfillManifest,
  state: BackfillSnapshot,
): BackfillPreview {
  validateBefore(manifest, state);
  const manifestHash = backfillHash(manifest);
  const after = {
    accounts: manifest.accounts,
    organizations: manifest.groups.filter(
      (g) => g.classification === "business",
    ),
    ownership: manifest.ownership,
  };
  const changes = [
    ...manifest.accounts.map(
      (a) =>
        `Account ${a.userId}: ${a.target.kind}; authorization v2 ${a.target.kind === "disable" || a.target.kind === "block" ? "blocked" : "enforced"}`,
    ),
    ...after.organizations.map(
      (g) =>
        `Create business ${g.organizationId} linked to legacy group ${g.legacyFranchiseeId}`,
    ),
    ...manifest.ownership.map(
      (o) =>
        `Store ${o.storeId}: ${o.isCurrent ? "verified current owner (full history)" : "verified former interval"} ${o.organizationId} [${o.startDate ?? "unknown"},${o.endDateExclusive ?? "current"})`,
    ),
  ];
  return {
    status: "review_required",
    manifestHash,
    reviewHash: backfillHash({
      manifestHash,
      policyHash: backfillHash(ACCESS_MANIFEST),
      before: state.stateHash,
      after,
    }),
    before: state,
    after,
    changes,
  };
}
function grantHash(state: BackfillSnapshot, manifest: BackfillManifest) {
  const ids = new Set(accountIds(manifest));
  const users = state.accounts
    .filter((a) => ids.has(a.userId))
    .map((a) => ({
      userId: a.userId,
      email: a.email,
      isActive: a.isActive,
      accessRevision: a.accessRevision,
      authorizationVersion: a.authorizationVersion,
      dbac: a.dbac,
    }));
  // Whole authority state intentionally detects later revocation/change instead of silently regranting.
  return backfillHash({
    users,
    accessState: state.accessState,
    stores: state.stores,
    policyHash: backfillHash(ACCESS_MANIFEST),
  });
}
async function auditedRun(client: PoolClient, manifest: BackfillManifest) {
  return (
    await client.query(
      "SELECT id::text,details FROM public.access_audit_events WHERE action='access.backfill.applied' AND details->>'manifestHash'=$1 ORDER BY id",
      [backfillHash(manifest)],
    )
  ).rows;
}
export async function inspectBackfill(
  db: Pool,
  targetInput: BackfillTarget,
): Promise<BackfillSnapshot> {
  const target = parseBackfillTarget(targetInput);
  assertPoolTarget(db, target);
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await databaseTarget(client, target);
    const result = await snapshot(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export async function previewBackfill(
  db: Pool,
  input: unknown,
  target: BackfillTarget,
): Promise<BackfillPreview> {
  const manifest = parseBackfillManifest(input);
  matchingTarget(manifest, target);
  assertPoolTarget(db, target);
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await databaseTarget(client, target);
    const result = preview(manifest, await snapshot(client));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
async function writePlan(client: PoolClient, manifest: BackfillManifest) {
  for (const group of manifest.groups.filter(
    (g) => g.classification === "business",
  )) {
    await client.query(
      "INSERT INTO public.access_organizations(id,name,legacy_franchisee_id) VALUES($1,$2,$3)",
      [group.organizationId, group.organizationName, group.legacyFranchiseeId],
    );
    for (const approval of group.approvals)
      await client.query(
        "INSERT INTO public.organization_module_approvals(organization_id,brand_key,module_id,enabled) VALUES($1,$2,$3,true)",
        [group.organizationId, approval.brandKey, approval.moduleId],
      );
  }
  for (const ownership of manifest.ownership) {
    await client.query(
      "INSERT INTO public.store_ownership_periods(id,store_id,organization_id,start_business_date,end_business_date,is_current,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        ownership.periodId,
        ownership.storeId,
        ownership.organizationId,
        ownership.startDate,
        ownership.endDateExclusive,
        ownership.isCurrent,
        ownership.evidence,
      ],
    );
    if (ownership.isCurrent) {
      const group = manifest.groups.find(
        (g) => g.organizationId === ownership.organizationId,
      )!;
      await client.query(
        "UPDATE public.stores SET owner_franchisee_id=$2 WHERE id=$1 AND owner_franchisee_id IS DISTINCT FROM $2",
        [ownership.storeId, group.legacyFranchiseeId],
      );
    }
  }
  for (const account of manifest.accounts) {
    const target = account.target;
    if (target.kind === "platform")
      await client.query(
        "INSERT INTO public.platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [account.userId],
      );
    if (target.kind === "staff") {
      await client.query(
        "INSERT INTO public.staff_access_profiles(id,user_id,profile_kind,brand_mode) VALUES($1,$2,$3,$4)",
        [
          target.profileId,
          account.userId,
          target.profileKind,
          target.brandMode,
        ],
      );
      for (const brand of target.brandKeys)
        await client.query(
          "INSERT INTO public.staff_brand_selections(profile_id,brand_key) VALUES($1,$2)",
          [target.profileId, brand],
        );
      for (const module of target.moduleIds)
        for (const action of ["read", "export"])
          await client.query(
            "INSERT INTO public.staff_module_grants(profile_id,module_id,action) VALUES($1,$2,$3)",
            [target.profileId, module, action],
          );
    }
    if (target.kind === "membership") {
      await client.query(
        "INSERT INTO public.organization_memberships(id,user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,$3,$4,$5,$6)",
        [
          target.membershipId,
          account.userId,
          target.organizationId,
          target.role,
          target.storeMode,
          target.moduleMode,
        ],
      );
      for (const storeId of target.storeIds)
        await client.query(
          "INSERT INTO public.membership_store_selections(membership_id,store_id) VALUES($1,$2)",
          [target.membershipId, storeId],
        );
      for (const moduleId of target.moduleIds)
        await client.query(
          "INSERT INTO public.membership_module_selections(membership_id,module_id) VALUES($1,$2)",
          [target.membershipId, moduleId],
        );
    }
    if (target.kind === "disable")
      await client.query(
        "UPDATE public.users SET is_active=false WHERE id=$1 AND is_active=true",
        [account.userId],
      );
    const state =
      target.kind === "disable" || target.kind === "block"
        ? "blocked"
        : "v2_enforced";
    await client.query(
      "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET state=EXCLUDED.state WHERE authorization_rollout_state.state IS DISTINCT FROM EXCLUDED.state",
      [account.userId, state],
    );
  }
}
export async function applyBackfill(
  db: Pool,
  input: unknown,
  target: BackfillTarget,
  approvedReviewHash: string,
): Promise<BackfillResult> {
  const manifest = parseBackfillManifest(input);
  matchingTarget(manifest, target);
  assertPoolTarget(db, target);
  if (!/^[0-9a-f]{64}$/.test(approvedReviewHash))
    deny("EXACT_REVIEW_HASH_REQUIRED");
  const client = await db.connect();
  try {
    // A repeatable snapshot taken before a lock wait could miss newly committed users.
    // READ COMMITTED observes current state after every source/authority table is write-locked.
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL statement_timeout='15s'");
    await databaseTarget(client, target);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('access-v2-management',0))",
    );
    for (const table of [...PROTECTED_TABLES, ...ACCESS_TABLES])
      await client.query(
        `LOCK TABLE public.${table} IN SHARE ROW EXCLUSIVE MODE`,
      );
    if (
      (
        await client.query(
          "SELECT to_regclass('recipe_catalog.access_grants') AS relation",
        )
      ).rows[0].relation
    )
      await client.query(
        "LOCK TABLE recipe_catalog.access_grants IN SHARE ROW EXCLUSIVE MODE",
      );
    const state = await snapshot(client);
    validateCoverage(manifest, state);
    const audit = await auditedRun(client, manifest);
    const manifestHash = backfillHash(manifest);
    if (audit.length) {
      if (
        audit.length !== 1 ||
        audit[0].details.reviewHash !== approvedReviewHash ||
        audit[0].details.postGrantHash !== grantHash(state, manifest)
      )
        deny("APPLIED_BACKFILL_CHANGED_OR_REVOKED");
      await client.query("COMMIT");
      return {
        status: "already_applied",
        manifestHash,
        reviewHash: approvedReviewHash,
        auditId: audit[0].id,
      };
    }
    const reviewed = preview(manifest, state);
    if (reviewed.reviewHash !== approvedReviewHash) deny("REVIEW_HASH_STALE");
    const protectedBefore = await protectedStateHash(client, state);
    await writePlan(client, manifest);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    const after = await snapshot(client);
    if ((await protectedStateHash(client, after)) !== protectedBefore)
      deny("PROTECTED_ACCOUNT_STATE_CHANGED");
    const details = {
      manifestHash,
      policyHash: backfillHash(ACCESS_MANIFEST),
      reviewHash: approvedReviewHash,
      postGrantHash: grantHash(after, manifest),
      mode: manifest.mode,
      accountIds: accountIds(manifest),
      organizationIds: manifest.groups
        .filter((g) => g.organizationId)
        .map((g) => g.organizationId),
      ownershipStoreIds: [...new Set(manifest.ownership.map((o) => o.storeId))],
      evidenceReference: manifest.evidenceReference,
    };
    const result = await client.query(
      "INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,action,target_type,target_id,reason,details) VALUES($1,'system','access.backfill.applied','reviewed_rollout',$2,$3,$4) RETURNING id::text",
      [manifest.actorUserId, manifestHash, manifest.reason, details],
    );
    await client.query("COMMIT");
    return {
      status: "applied",
      manifestHash,
      reviewHash: approvedReviewHash,
      auditId: result.rows[0].id,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
