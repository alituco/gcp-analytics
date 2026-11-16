import type { Request } from "express";
import type {
  AuthCapability,
  RequestAuthContext,
} from "../auth/authorization.service";
import { ACCESS_MANIFEST, getModuleDefinition } from "./manifest";
import {
  classifyAccessOperation,
  type AccessOperation,
  type OperationScopeAdapter,
} from "./operations";
import {
  authorizeDbacOperation,
  authorizeModuleOperation,
  parseContextSelection,
  resolveAccessContext,
  resolveAuthorizationMode,
} from "./policy";
import type { LoadedAccess } from "./repository";
import type { AccessExecution } from "./runtime";
import { resolveStoreScope } from "./scope";
import type {
  AuthorizedStoreScope,
  ContextSelection,
  ResolvedAccessContext,
} from "./types";

export class AccessHttpError extends Error {
  constructor(
    readonly code: string,
    readonly status: 403 | 503 = 403,
  ) {
    super("This account cannot access the requested resource.");
  }
}

/** Add an adapter here only after its data/aggregate isolation tests pass. */
export const IMPLEMENTED_ACCESS_ADAPTERS = new Set<OperationScopeAdapter>([
  "stores",
  "daily-sales",
  "weekly-sales",
  "hourly-sales",
  "dunn-hot-cold",
  "store-profiles",
  "franchisee-scorecard",
  "labor",
  "royalty",
  "ezcater-overview",
  "recipe-catalog",
  "historical-checks",
  "item-sales-groups",
  "item-sales-export",
  "cogs-item-pricing",
  "daily-reports",
  "site-zeus",
]);

const MODULE_ADAPTERS: Record<string, OperationScopeAdapter> = {
  "daily-sales": "daily-sales",
  "weekly-sales": "weekly-sales",
  "hourly-sales": "hourly-sales",
  "dunn-hot-cold-analysis": "dunn-hot-cold",
  "store-profiles": "store-profiles",
  "franchisee-score-card": "franchisee-scorecard",
  "rusty-plum-labor-report": "labor",
  royalty: "royalty",
  "ezcater-overview": "ezcater-overview",
  "reciprofity-recipes": "recipe-catalog",
  "dunn-historical-checks": "historical-checks",
  "item-sales": "item-sales-groups",
  "cogs-items": "cogs-item-pricing",
  "daily-reports": "daily-reports",
  "site-zeus": "site-zeus",
};

export type AccessContextOption = {
  key: string;
  label: string;
  kind: ContextSelection["kind"];
  role: string;
};
export type AccessView = {
  version: 2;
  contexts: AccessContextOption[];
  selectedContext: string | null;
  effectiveModulesByBrand: Record<string, string[]>;
  canManagePlatform: boolean;
  canManageTeam: boolean;
};

function contextKey(selection: ContextSelection): string {
  return selection.kind === "organization"
    ? `organization:${selection.id}`
    : selection.kind;
}

export function listAccessContexts(
  loaded: LoadedAccess,
): AccessContextOption[] {
  const candidates: Array<{
    selection: ContextSelection;
    label: string;
    role: string;
  }> = [
    {
      selection: { kind: "platform" },
      label: "Platform administration",
      role: "platform_admin",
    },
    {
      selection: { kind: "staff" },
      label: "Corporate reporting",
      role: "corporate_viewer",
    },
    { selection: { kind: "dbac" }, label: "DBAC", role: "dbac" },
    ...loaded.snapshot.memberships.map((m) => ({
      selection: { kind: "organization" as const, id: m.organizationId },
      label: loaded.organizationNames[m.organizationId] ?? "Business",
      role: m.role,
    })),
  ];
  return candidates
    .filter(
      ({ selection }) => resolveAccessContext(loaded.snapshot, selection).ok,
    )
    .map(({ selection, label, role }) => ({
      key: contextKey(selection),
      label,
      kind: selection.kind,
      role,
    }));
}

export function buildAccessView(
  loaded: LoadedAccess,
  context: ResolvedAccessContext | null,
  selected: ContextSelection | null,
): AccessView {
  const modules: Record<string, string[]> = {};
  if (context) {
    for (const [moduleId, definition] of Object.entries(ACCESS_MANIFEST)) {
      if (
        context.kind !== "platform" &&
        moduleId !== "dbac-sales" &&
        (!MODULE_ADAPTERS[moduleId] ||
          !IMPLEMENTED_ACCESS_ADAPTERS.has(MODULE_ADAPTERS[moduleId]))
      )
        continue;
      for (const brandKey of Object.keys(definition.readiness)) {
        if (
          !authorizeModuleOperation(context, {
            moduleId,
            action: "read",
            brandKey,
          }).ok
        )
          continue;
        if (
          definition.dataScope === "store_dates" ||
          definition.dataScope === "stores"
        ) {
          if (
            !resolveStoreScope(
              context,
              { moduleId, action: "read", brandKey },
              loaded.stores,
            ).ok
          )
            continue;
        }
        (modules[brandKey] ??= []).push(moduleId);
      }
    }
  }
  return {
    version: 2,
    contexts: listAccessContexts(loaded),
    selectedContext: context && selected ? contextKey(selected) : null,
    effectiveModulesByBrand: modules,
    canManagePlatform: context?.kind === "platform",
    canManageTeam:
      context?.kind === "platform" ||
      (context?.kind === "organization" &&
        context.membership.role !== "viewer"),
  };
}

function requestedBrands(
  req: Pick<Request, "query">,
  operation: AccessOperation,
): string[] {
  if (operation.kind !== "module" && operation.kind !== "store-options")
    return [];
  if (operation.brandKey) return [operation.brandKey];
  const value = operation.brandQuery
    ? req.query[operation.brandQuery]
    : undefined;
  const raw = Array.isArray(value) ? value : [value];
  if (raw.some((v) => typeof v !== "string"))
    throw new AccessHttpError("INVALID_BRAND");
  const brands = raw.flatMap((v) =>
    (v as string).split(",").map((b) => b.trim()),
  );
  if (!brands.length || brands.some((b) => !/^[a-z][a-z0-9_]{0,79}$/.test(b)))
    throw new AccessHttpError("INVALID_BRAND");
  return [...new Set(brands)];
}

/** Translate a v2 grant into the old controllers' read interface, never their role authority. */
export function buildV2RequestAuthContext(
  loaded: LoadedAccess,
  req: Pick<Request, "method" | "baseUrl" | "path" | "query" | "headers">,
): RequestAuthContext {
  const mode = resolveAuthorizationMode(loaded.snapshot.account);
  if (!mode.ok || mode.value !== "v2")
    throw new AccessHttpError("ACCESS_DISABLED");
  const operation = classifyAccessOperation(req);
  if (!operation) throw new AccessHttpError("OPERATION_FORBIDDEN");
  const selection = parseContextSelection(req.headers["x-access-context"]);
  let context: ResolvedAccessContext | null = null;
  if (selection.ok) {
    const resolved = resolveAccessContext(loaded.snapshot, selection.value);
    if (resolved.ok) context = resolved.value;
    else if (operation.kind !== "identity")
      throw new AccessHttpError("CONTEXT_FORBIDDEN");
  } else if (operation.kind !== "identity") {
    throw new AccessHttpError(
      selection.reason === "context_required"
        ? "CONTEXT_REQUIRED"
        : "CONTEXT_FORBIDDEN",
    );
  }
  const view = buildAccessView(
    loaded,
    context,
    selection.ok ? selection.value : null,
  );
  const scopes: Record<string, AuthorizedStoreScope> = {};
  const accessibleStoreIdsByBrand: Record<string, number[]> = {};
  const accessibleStoreIdNumsByBrand: Record<string, number[]> = {};
  const capabilities = new Set<AuthCapability>();
  if (context?.kind === "platform") {
    for (const value of [
      "analytics.read",
      "dbac.sales.read",
      "dbac.sales.manage",
      "data_validation.admin",
      "dunn.lto.export",
      "dunn.lto.manage",
      "dunn.plum.admin",
      "rusty.plum.admin",
      "store_profiles.tags.edit",
      "store_profiles.edit",
      "features.preview",
    ] as AuthCapability[])
      capabilities.add(value);
  } else if (context?.kind === "dbac") {
    capabilities.add("dbac.sales.read");
    if (context.level === "manage") capabilities.add("dbac.sales.manage");
  } else if (Object.keys(view.effectiveModulesByBrand).length) {
    capabilities.add("analytics.read");
  }
  const attachScope = (brandKey: string, moduleId: string, action: string) => {
    if (!context) throw new AccessHttpError("CONTEXT_REQUIRED");
    const scoped = resolveStoreScope(
      context,
      { moduleId, action, brandKey },
      loaded.stores,
    );
    if (!scoped.ok) throw new AccessHttpError("SCOPE_FORBIDDEN");
    scopes[brandKey] = scoped.value;
  };
  if (operation.kind === "module") {
    if (!context) throw new AccessHttpError("CONTEXT_REQUIRED");
    if (
      context.kind !== "platform" &&
      !IMPLEMENTED_ACCESS_ADAPTERS.has(operation.scopeAdapter)
    )
      throw new AccessHttpError("MODULE_NOT_READY");
    for (const brandKey of requestedBrands(req, operation)) {
      const grant = authorizeModuleOperation(context, {
        ...operation,
        brandKey,
      });
      if (!grant.ok) throw new AccessHttpError("MODULE_FORBIDDEN");
      if (
        grant.value.dataScope === "stores" ||
        grant.value.dataScope === "store_dates"
      )
        attachScope(brandKey, operation.moduleId, operation.action);
    }
  } else if (operation.kind === "store-options") {
    if (!context) throw new AccessHttpError("CONTEXT_REQUIRED");
    for (const brandKey of requestedBrands(req, operation)) {
      const moduleId = operation.eligibleModuleIds.find(
        (id) =>
          authorizeModuleOperation(context!, {
            moduleId: id,
            action: "read",
            brandKey,
          }).ok,
      );
      if (!moduleId) throw new AccessHttpError("MODULE_FORBIDDEN");
      attachScope(brandKey, moduleId, "read");
    }
  } else if (operation.kind === "dbac") {
    if (!context || !authorizeDbacOperation(context, operation.action).ok)
      throw new AccessHttpError("DBAC_FORBIDDEN");
  } else if (operation.kind === "platform-admin") {
    if (context?.kind !== "platform")
      throw new AccessHttpError("PLATFORM_REQUIRED");
  }
  // Bootstrap and platform administration need a roster for their selected context,
  // but each actual module request above resolves its own module-specific scope.
  if (operation.kind === "identity" || operation.kind === "platform-admin") {
    for (const [brandKey, modules] of Object.entries(
      view.effectiveModulesByBrand,
    )) {
      const moduleId = modules.find((id) =>
        ["stores", "store_dates"].includes(
          getModuleDefinition(id)?.dataScope ?? "",
        ),
      );
      if (moduleId) attachScope(brandKey, moduleId, "read");
    }
  }
  for (const [brandKey, scope] of Object.entries(scopes)) {
    const ids = [...new Set(scope.windows.map((w) => w.storeId))];
    accessibleStoreIdsByBrand[brandKey] = ids;
    accessibleStoreIdNumsByBrand[brandKey] = loaded.stores
      .filter((s) => ids.includes(s.storeId))
      .map((s) => (/^\d+$/.test(s.storeKey) ? Number(s.storeKey) : Number.NaN))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
  }
  const accessibleBrands =
    operation.kind === "identity" || operation.kind === "platform-admin"
      ? Object.keys(view.effectiveModulesByBrand).filter(
          (key) => key !== "dbac",
        )
      : operation.kind === "module" || operation.kind === "store-options"
        ? requestedBrands(req, operation)
        : [];
  const role = context?.kind === "platform" ? "admin" : "viewer";
  const execution: AccessExecution = { loaded, context, operation, scopes };
  return {
    user: { ...loaded.user, role },
    role,
    accessProfile: "standard",
    accessibleBrands,
    accessibleStoreIdsByBrand,
    accessibleStoreIdNumsByBrand,
    capabilities: [...capabilities],
    hasBrandAccess: (brandKey) => accessibleBrands.includes(brandKey),
    hasCapability: (capability) => capabilities.has(capability),
    accessV2: execution,
    accessView: view,
  };
}
