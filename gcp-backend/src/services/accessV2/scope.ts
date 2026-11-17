import { createHash } from "node:crypto";
import { ACCESS_MANIFEST, type AccessManifest } from "./manifest";
import {
  allow,
  authorizeModuleOperation,
  deny,
  validId,
  validRevision,
} from "./policy";
import type {
  AccessDecision,
  AuthorizedStoreScope,
  DateWindow,
  OwnershipPeriod,
  ResolvedAccessContext,
  StoreAccessRecord,
  StoreDateWindow,
  StoreScopeRequest,
} from "./types";

export function isBusinessDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000")
  )
    return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}
function validWindow(window: DateWindow): boolean {
  return (
    !!window &&
    (window.startDate === null || isBusinessDate(window.startDate)) &&
    (window.endDateExclusive === null ||
      isBusinessDate(window.endDateExclusive)) &&
    (window.startDate === null ||
      window.endDateExclusive === null ||
      window.startDate < window.endDateExclusive)
  );
}
const start = (window: DateWindow) => window.startDate ?? "";
const end = (window: DateWindow) => window.endDateExclusive ?? "~";

/** Only use on AUTHORIZED windows; an unknown ownership start must never enter this function. */
export function normalizeDateWindows(
  windows: readonly DateWindow[],
): AccessDecision<readonly DateWindow[]> {
  if (windows.some((window) => !validWindow(window)))
    return deny("invalid_filter");
  const sorted = windows
    .map((window) => ({ ...window }))
    .sort(
      (a, b) =>
        start(a).localeCompare(start(b)) || end(a).localeCompare(end(b)),
    );
  const merged: DateWindow[] = [];
  for (const window of sorted) {
    const last = merged[merged.length - 1];
    if (!last || start(window) > end(last)) merged.push(window);
    else
      merged[merged.length - 1] = {
        startDate: last.startDate,
        endDateExclusive:
          end(window) > end(last)
            ? window.endDateExclusive
            : last.endDateExclusive,
      };
  }
  return allow(merged);
}

export function intersectDateWindows(
  windows: readonly DateWindow[],
  limit: DateWindow,
): AccessDecision<readonly DateWindow[]> {
  if (!validWindow(limit)) return deny("invalid_filter");
  const normalized = normalizeDateWindows(windows);
  if (!normalized.ok) return normalized;
  const intersected: DateWindow[] = [];
  for (const window of normalized.value) {
    const lower =
      start(window) > start(limit) ? window.startDate : limit.startDate;
    const upper =
      end(window) < end(limit)
        ? window.endDateExclusive
        : limit.endDateExclusive;
    if (lower !== null && upper !== null && lower >= upper) continue;
    intersected.push({ startDate: lower, endDateExclusive: upper });
  }
  return allow(intersected);
}

function validOwnership(periods: readonly OwnershipPeriod[]): boolean {
  if (periods.filter((p) => p.isCurrent).length > 1) return false;
  for (const p of periods) {
    if (
      !p.organizationId ||
      !validRevision(p.revision) ||
      typeof p.isCurrent !== "boolean" ||
      (p.isCurrent
        ? p.endDateExclusive !== null
        : !isBusinessDate(p.endDateExclusive)) ||
      (p.startDate !== null && !isBusinessDate(p.startDate)) ||
      (p.startDate !== null &&
        p.endDateExclusive !== null &&
        p.startDate >= p.endDateExclusive)
    )
      return false;
  }
  const known = periods
    .filter((p) => p.startDate !== null)
    .sort((a, b) => start(a).localeCompare(start(b)));
  return known.every(
    (period, index) => index === 0 || start(period) >= end(known[index - 1]),
  );
}

function organizationWindows(
  context: Extract<ResolvedAccessContext, { kind: "organization" }>,
  store: StoreAccessRecord,
): readonly DateWindow[] {
  const ownPeriods = store.ownershipPeriods.filter(
    (period) => period.organizationId === context.organization.id,
  );
  if (ownPeriods.some((period) => period.isCurrent))
    return [{ startDate: null, endDateExclusive: null }];
  // Null start in an ownership record means UNKNOWN, never negative infinity.
  return ownPeriods
    .filter(
      (period) => period.startDate !== null && period.endDateExclusive !== null,
    )
    .map((period) => ({
      startDate: period.startDate,
      endDateExclusive: period.endDateExclusive,
    }));
}

/** A successful result MUST be applied to every row source before aggregation or artifact creation. */
export function resolveStoreScope(
  context: ResolvedAccessContext,
  request: StoreScopeRequest,
  stores: readonly StoreAccessRecord[],
  manifest: AccessManifest = ACCESS_MANIFEST,
): AccessDecision<AuthorizedStoreScope> {
  const permission = authorizeModuleOperation(context, request, manifest);
  if (!permission.ok) return permission;
  if (
    permission.value.dataScope !== "store_dates" &&
    permission.value.dataScope !== "stores"
  )
    return deny("scope_adapter_required");
  if (!request.brandKey) return deny("brand_forbidden");
  if (request.dateRange !== undefined && !validWindow(request.dateRange))
    return deny("invalid_filter");
  if (
    request.requestedStoreIds !== undefined &&
    (!Array.isArray(request.requestedStoreIds) ||
      request.requestedStoreIds.some((id) => !validId(id)))
  )
    return deny("invalid_filter");
  if (request.requestedStoreIds?.length === 0) return deny("no_store_access");
  if (context.kind === "account") {
    const scopes: AuthorizedStoreScope[] = [];
    for (const child of context.contexts) {
      // Apply request filters only AFTER combining the independently authorized
      // scopes: a store allowed by B must not be rejected by A's narrower grant.
      if (!authorizeModuleOperation(child, request, manifest).ok) continue;
      const scope = resolveStoreScope(
        child,
        {
          moduleId: request.moduleId,
          action: request.action,
          brandKey: request.brandKey,
        },
        stores,
        manifest,
      );
      if (scope.ok) scopes.push(scope.value);
      else if (scope.reason !== "no_store_access") return scope;
    }
    return unionStoreScopes(context, request, scopes);
  }
  const brandStores = stores.filter(
    (store) => store.brandKey === request.brandKey,
  );
  if (
    brandStores.some(
      (store) =>
        !validId(store.storeId) || !validRevision(store.ownershipRevision),
    ) ||
    new Set(brandStores.map((store) => store.storeId)).size !==
      brandStores.length
  )
    return deny("invalid_snapshot");
  const eligible = new Map<
    number,
    { store: StoreAccessRecord; windows: readonly DateWindow[] }
  >();
  for (const store of brandStores) {
    if (
      context.kind === "organization" &&
      context.membership.storeMode === "selected" &&
      !context.membership.selectedStoreIds.includes(store.storeId)
    )
      continue;
    if (!validOwnership(store.ownershipPeriods))
      return deny("invalid_ownership");
    const windows =
      context.kind === "organization"
        ? organizationWindows(context, store)
        : [{ startDate: null, endDateExclusive: null }];
    if (windows.length) eligible.set(store.storeId, { store, windows });
  }
  const selected =
    request.requestedStoreIds === undefined
      ? [...eligible.keys()]
      : [...new Set(request.requestedStoreIds)];
  if (selected.some((id) => !eligible.has(id))) return deny("store_forbidden");
  const windows: StoreDateWindow[] = [];
  const revisions: Array<
    [number, number, StoreAccessRecord["ownershipSource"]]
  > = [];
  for (const storeId of selected.sort((a, b) => a - b)) {
    const item = eligible.get(storeId)!;
    const bounds = intersectDateWindows(
      item.windows,
      request.dateRange ?? { startDate: null, endDateExclusive: null },
    );
    if (!bounds.ok) return bounds;
    if (!bounds.value.length) continue;
    revisions.push([
      storeId,
      item.store.ownershipRevision,
      item.store.ownershipSource,
    ]);
    windows.push(...bounds.value.map((window) => ({ storeId, ...window })));
  }
  if (!windows.length) return deny("no_store_access");
  const result = {
    userId: context.userId,
    contextKey: context.contextKey,
    moduleId: request.moduleId,
    action: request.action,
    brandKey: request.brandKey,
    windows,
  };
  return allow({
    ...result,
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify({
          ...result,
          policyRevision: context.revision,
          ownershipRevisions: revisions,
        }),
      )
      .digest("hex"),
  });
}

/** Combine already-authorized operation scopes, preserving each store's date
 * union. The roster sentinel is only for metadata spanning multiple modules. */
export function unionStoreScopes(
  context: ResolvedAccessContext,
  request: StoreScopeRequest,
  scopes: readonly AuthorizedStoreScope[],
): AccessDecision<AuthorizedStoreScope> {
  if (
    !request.brandKey ||
    scopes.some(
      (scope) =>
        scope.userId !== context.userId ||
        scope.brandKey !== request.brandKey ||
        scope.action !== request.action ||
        (request.moduleId !== "store-options" &&
          scope.moduleId !== request.moduleId),
    )
  )
    return deny("invalid_snapshot");
  if (request.dateRange !== undefined && !validWindow(request.dateRange))
    return deny("invalid_filter");
  if (
    request.requestedStoreIds !== undefined &&
    (!Array.isArray(request.requestedStoreIds) ||
      request.requestedStoreIds.some((id) => !validId(id)))
  )
    return deny("invalid_filter");
  if (request.requestedStoreIds?.length === 0) return deny("no_store_access");
  const byStore = new Map<number, DateWindow[]>();
  for (const scope of scopes)
    for (const window of scope.windows) {
      if (!validId(window.storeId)) return deny("invalid_snapshot");
      const list = byStore.get(window.storeId) ?? [];
      list.push({
        startDate: window.startDate,
        endDateExclusive: window.endDateExclusive,
      });
      byStore.set(window.storeId, list);
    }
  const selected =
    request.requestedStoreIds === undefined
      ? [...byStore.keys()]
      : [...new Set(request.requestedStoreIds)];
  if (selected.some((id) => !byStore.has(id))) return deny("store_forbidden");
  const windows: StoreDateWindow[] = [];
  for (const storeId of selected.sort((a, b) => a - b)) {
    const normalized = intersectDateWindows(
      byStore.get(storeId)!,
      request.dateRange ?? { startDate: null, endDateExclusive: null },
    );
    if (!normalized.ok) return normalized;
    windows.push(...normalized.value.map((window) => ({ storeId, ...window })));
  }
  if (!windows.length) return deny("no_store_access");
  const result = {
    userId: context.userId,
    contextKey: context.contextKey,
    moduleId: request.moduleId,
    action: request.action,
    brandKey: request.brandKey,
    windows,
  };
  return allow({
    ...result,
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify({
          ...result,
          policyRevision: context.revision,
          contributors: scopes.map((scope) => scope.fingerprint).sort(),
        }),
      )
      .digest("hex"),
  });
}

export function isStoreDateAuthorized(
  scope: AuthorizedStoreScope,
  storeId: number,
  businessDate: string,
): boolean {
  return (
    validId(storeId) &&
    isBusinessDate(businessDate) &&
    scope.windows.some(
      (window) =>
        window.storeId === storeId &&
        (window.startDate === null || businessDate >= window.startDate) &&
        (window.endDateExclusive === null ||
          businessDate < window.endDateExclusive),
    )
  );
}

/** Aggregates without daily detail may be used only when their ENTIRE period is covered. */
export function coversStoreDateRange(
  scope: AuthorizedStoreScope,
  storeId: number,
  range: DateWindow,
): boolean {
  if (!validWindow(range) || !validId(storeId)) return false;
  const normalized = normalizeDateWindows(
    scope.windows.filter((window) => window.storeId === storeId),
  );
  return (
    normalized.ok &&
    normalized.value.some(
      (window) => start(window) <= start(range) && end(window) >= end(range),
    )
  );
}
