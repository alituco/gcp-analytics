import {
  ACCESS_MANIFEST,
  getModuleDefinition,
  type AccessManifest,
  type ModuleDefinition,
} from "./manifest";
import type {
  AccessDecision,
  AccessSnapshot,
  AccountAccess,
  ContextSelection,
  DenialReason,
  MembershipRole,
  ModuleOperation,
  ResolvedAccessContext,
  ScopedAccessContext,
} from "./types";

export const deny = (reason: DenialReason): AccessDecision<never> => ({
  ok: false,
  reason,
});
export const allow = <T>(value: T): AccessDecision<T> => ({ ok: true, value });
export const validRevision = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;
export const validId = (value: number): boolean =>
  Number.isSafeInteger(value) && value > 0;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const roles: readonly string[] = ["owner", "admin", "viewer"];
const readAction = (action: string) => action === "read" || action === "export";

/** The sentinel and rollout row must agree. A failed/missing v2 lookup never means legacy. */
export function resolveAuthorizationMode(
  account: AccountAccess,
): AccessDecision<"legacy" | "v2"> {
  if (!account || !validId(account.userId) || !validRevision(account.revision))
    return deny("invalid_snapshot");
  if (account.isActive !== true) return deny("inactive_account");
  if (account.rolloutState === "blocked") return deny("blocked_account");
  if (
    account.authorizationVersion === 1 &&
    (account.rolloutState === null || account.rolloutState === "legacy")
  )
    return allow("legacy");
  if (
    account.authorizationVersion === 2 &&
    account.rolloutState === "v2_enforced"
  )
    return allow("v2");
  return deny("invalid_snapshot");
}

export function parseContextSelection(
  header: unknown,
): AccessDecision<ContextSelection> {
  if (header === undefined) return allow({ kind: "account" });
  if (typeof header !== "string") return deny("context_forbidden");
  const value = header.trim();
  if (
    value === "account" ||
    value === "platform" ||
    value === "staff" ||
    value === "dbac"
  )
    return allow({ kind: value });
  if (value.startsWith("organization:") && UUID.test(value.slice(13)))
    return allow({ kind: "organization", id: value.slice(13).toLowerCase() });
  return deny("context_forbidden");
}

/** Resolve one selected context only. Global platform/staff grants are not copied into it. */
export function resolveAccessContext(
  snapshot: AccessSnapshot,
  selection: ContextSelection | null | undefined,
): AccessDecision<ResolvedAccessContext> {
  const mode = resolveAuthorizationMode(snapshot.account);
  if (!mode.ok) return mode;
  if (mode.value !== "v2") return deny("legacy_account");
  if (!selection) return deny("context_required");
  const { userId, revision } = snapshot.account;
  const base = { userId, revision: `account:${revision}` };
  if (selection.kind === "account") {
    const candidates: ContextSelection[] = [
      { kind: "platform" },
      { kind: "staff" },
      { kind: "dbac" },
      ...[...new Set(snapshot.memberships.map((m) => m.organizationId))]
        .sort()
        .map((id) => ({ kind: "organization" as const, id })),
    ];
    const contexts: ScopedAccessContext[] = [];
    for (const candidate of candidates) {
      const resolved = resolveAccessContext(snapshot, candidate);
      if (resolved.ok && resolved.value.kind !== "account")
        contexts.push(resolved.value);
      else if (!resolved.ok && resolved.reason !== "context_forbidden")
        return resolved;
    }
    contexts.sort((a, b) => a.contextKey.localeCompare(b.contextKey));
    return allow({
      ...base,
      kind: "account",
      contextKey: "account",
      contexts,
      revision: JSON.stringify([
        base.revision,
        contexts.map((c) => [c.contextKey, c.revision]),
      ]),
    });
  }
  if (selection.kind === "platform") {
    if (snapshot.platformAdmin?.isActive !== true)
      return deny("context_forbidden");
    if (!validRevision(snapshot.platformAdmin.revision))
      return deny("invalid_snapshot");
    return allow({
      ...base,
      kind: "platform",
      contextKey: "platform",
      revision: `${base.revision};platform:${snapshot.platformAdmin.revision}`,
    });
  }
  if (selection.kind === "dbac") {
    if (snapshot.dbacGrant !== "read" && snapshot.dbacGrant !== "manage")
      return deny("context_forbidden");
    if (!validRevision(snapshot.dbacRevision)) return deny("invalid_snapshot");
    return allow({
      ...base,
      kind: "dbac",
      contextKey: "dbac",
      level: snapshot.dbacGrant,
      revision: `${base.revision};dbac:${snapshot.dbacRevision}:${snapshot.dbacGrant}`,
    });
  }
  if (selection.kind === "staff") {
    const profiles = snapshot.staffProfiles.filter((p) => p.userId === userId);
    if (profiles.length > 1) return deny("invalid_snapshot");
    const profile = profiles[0];
    if (!profile || profile.isActive !== true) return deny("context_forbidden");
    if (
      !validRevision(profile.revision) ||
      !profile.id ||
      !["corporate_viewer", "custom_staff"].includes(profile.profileKind) ||
      !["all", "selected"].includes(profile.brandMode)
    )
      return deny("invalid_snapshot");
    return allow({
      ...base,
      kind: "staff",
      profile,
      contextKey: `staff:${profile.id}`,
      revision: `${base.revision};staff:${profile.revision}`,
    });
  }
  if (selection.kind !== "organization") return deny("context_forbidden");
  const organizations = snapshot.organizations.filter(
    (o) => o.id === selection.id,
  );
  const memberships = snapshot.memberships.filter(
    (m) => m.userId === userId && m.organizationId === selection.id,
  );
  if (organizations.length > 1 || memberships.length > 1)
    return deny("invalid_snapshot");
  const organization = organizations[0];
  const membership = memberships[0];
  if (
    !organization ||
    organization.isActive !== true ||
    !membership ||
    membership.status !== "active"
  )
    return deny("context_forbidden");
  if (
    !validRevision(organization.revision) ||
    !validRevision(membership.revision) ||
    !membership.id ||
    !roles.includes(membership.role) ||
    !["selected", "all_eligible"].includes(membership.storeMode) ||
    !["selected", "all_approved"].includes(membership.moduleMode) ||
    membership.selectedStoreIds.some((id) => !validId(id)) ||
    (membership.role !== "viewer" &&
      (membership.storeMode !== "all_eligible" ||
        membership.moduleMode !== "all_approved"))
  )
    return deny("invalid_snapshot");
  const moduleApprovals = snapshot.brandModuleApprovals;
  const keys = moduleApprovals.map((a) => `${a.brandKey}/${a.moduleId}`);
  if (
    !validRevision(snapshot.brandModulesRevision) ||
    new Set(keys).size !== keys.length ||
    moduleApprovals.some((a) => !validRevision(a.revision))
  )
    return deny("invalid_snapshot");
  return allow({
    ...base,
    kind: "organization",
    organization,
    membership,
    moduleApprovals,
    contextKey: `organization:${organization.id}:${membership.id}`,
    revision: `${base.revision};organization:${organization.revision};membership:${membership.revision};brandModules:${snapshot.brandModulesRevision};modules:${moduleApprovals
      .map((a) => `${a.brandKey}/${a.moduleId}/${a.revision}/${a.enabled}`)
      .sort()
      .join(",")}`,
  });
}

export function authorizeDbacOperation(
  context: ResolvedAccessContext,
  action: "read" | "manage",
): AccessDecision<true> {
  if (action !== "read" && action !== "manage") return deny("action_forbidden");
  if (context.kind === "account")
    return context.contexts.some(
      (child) => authorizeDbacOperation(child, action).ok,
    )
      ? allow(true)
      : deny("context_forbidden");
  if (context.kind === "platform") return allow(true);
  if (context.kind !== "dbac") return deny("context_forbidden");
  return action === "read" || context.level === "manage"
    ? allow(true)
    : deny("action_forbidden");
}

/** This checks permission/readiness, not whether a query adapter has enforced store/date bounds. */
export function authorizeModuleOperation(
  context: ResolvedAccessContext,
  operation: ModuleOperation,
  manifest: AccessManifest = ACCESS_MANIFEST,
): AccessDecision<ModuleDefinition> {
  if (context.kind === "account") {
    for (const child of context.contexts) {
      const granted = authorizeModuleOperation(child, operation, manifest);
      if (granted.ok) return granted;
    }
    return deny("module_forbidden");
  }
  const definition = getModuleDefinition(
    operation.moduleId,
    manifest,
    operation.brandKey,
    context.kind === "staff" ? context.profile : undefined,
  );
  if (!definition) return deny("unknown_module");
  if (!(definition.actions as readonly string[]).includes(operation.action))
    return deny("action_forbidden");
  if (operation.moduleId === "dbac-sales") {
    if (operation.brandKey !== undefined && operation.brandKey !== "dbac")
      return deny("brand_forbidden");
    const permission = authorizeDbacOperation(context, "read");
    if (!permission.ok) return permission;
    return definition.readiness.dbac === "ready"
      ? allow(definition)
      : deny("module_unavailable");
  }
  if (!operation.brandKey) return deny("brand_forbidden");
  if (
    !Object.hasOwn(definition.readiness, operation.brandKey) ||
    definition.readiness[operation.brandKey] !== "ready"
  )
    return deny("module_unavailable");
  if (context.kind === "platform") return allow(definition);
  if (context.kind === "dbac") return deny("context_forbidden");
  if (context.kind === "staff") {
    if (
      context.profile.brandMode !== "all" &&
      !context.profile.brandKeys.includes(operation.brandKey)
    )
      return deny("brand_forbidden");
    if (operation.moduleId === "export-data") {
      const canDownloadSales =
        context.profile.profileKind === "corporate_viewer" &&
        ["read", "export"].every(
          (action) =>
            authorizeModuleOperation(
              context,
              { ...operation, moduleId: "daily-sales", action },
              manifest,
            ).ok,
        );
      return canDownloadSales ? allow(definition) : deny("module_forbidden");
    }
    if (!readAction(operation.action)) {
      // The MOOYAH Recipes checkbox includes recipe edits and flag answers.
      // Reuse the read decision, including explicit brand and profile checks.
      if (
        operation.moduleId === "reciprofity-recipes" &&
        operation.brandKey === "mooyah" &&
        operation.action === "recipes.manage"
      )
        return authorizeModuleOperation(
          context,
          { ...operation, action: "read" },
          manifest,
        );
      // Only corporate Dunn Item Sales reporters can build custom reports and
      // maintain the shared item lists those reports use.
      const allowed =
        operation.moduleId === "item-sales" &&
        operation.brandKey === "dunn_brothers" &&
        definition.corporateEligible &&
        context.profile.profileKind === "corporate_viewer" &&
        ["catalog.search", "groups.create", "groups.update"].includes(
          operation.action,
        ) &&
        ["read", "export"].every((action) =>
          context.profile.moduleGrants.some(
            (g) => g.moduleId === "item-sales" && g.action === action,
          ),
        );
      return allowed ? allow(definition) : deny("action_forbidden");
    }
    if (
      !definition.corporateEligible ||
      !context.profile.moduleGrants.some(
        (g) =>
          g.moduleId === operation.moduleId && g.action === operation.action,
      )
    )
      return deny("module_forbidden");
    return allow(definition);
  }
  if (!readAction(operation.action)) return deny("action_forbidden");
  if (!definition.franchiseeEligible) return deny("module_forbidden");
  if (
    !context.moduleApprovals.some(
      (a) =>
        a.enabled === true &&
        a.brandKey === operation.brandKey &&
        a.moduleId === operation.moduleId,
    )
  )
    return deny("module_forbidden");
  if (
    context.membership.moduleMode === "selected" &&
    !context.membership.selectedModuleIds.includes(operation.moduleId)
  )
    return deny("module_forbidden");
  return allow(definition);
}

export function hasPlatformAccess(
  context: ResolvedAccessContext | null | undefined,
): boolean {
  return (
    context?.kind === "platform" ||
    (context?.kind === "account" &&
      context.contexts.some((child) => child.kind === "platform"))
  );
}

/** Role transition only: assignment stores/modules must separately fit the organization's approved scope. */
export function authorizeMembershipRoleChange(
  context: ResolvedAccessContext,
  change: Readonly<{
    organizationId: string;
    targetUserId?: number;
    currentRole: MembershipRole | null;
    nextRole: MembershipRole | null;
  }>,
): AccessDecision<true> {
  if (
    !change.organizationId ||
    (change.targetUserId !== undefined && !validId(change.targetUserId)) ||
    (change.currentRole !== null && !roles.includes(change.currentRole)) ||
    (change.nextRole !== null && !roles.includes(change.nextRole)) ||
    (change.currentRole === null && change.nextRole === null)
  )
    return deny("delegation_forbidden");
  if (context.kind === "platform") return allow(true);
  if (
    context.kind !== "organization" ||
    context.organization.id !== change.organizationId ||
    change.targetUserId === context.userId
  )
    return deny("delegation_forbidden");
  const permitted =
    context.membership.role === "owner"
      ? ["admin", "viewer"]
      : context.membership.role === "admin"
        ? ["viewer"]
        : [];
  if (
    !permitted.length ||
    (change.currentRole !== null && !permitted.includes(change.currentRole)) ||
    (change.nextRole !== null && !permitted.includes(change.nextRole))
  )
    return deny("delegation_forbidden");
  return allow(true);
}
