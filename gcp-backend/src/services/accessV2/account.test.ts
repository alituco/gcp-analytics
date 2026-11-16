import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeDbacOperation,
  authorizeMembershipRoleChange,
  authorizeModuleOperation,
  resolveAccessContext,
} from "./policy";
import {
  coversStoreDateRange,
  isStoreDateAuthorized,
  resolveStoreScope,
} from "./scope";
import { buildV2RequestAuthContext } from "./http";
import {
  currentStore,
  ORGANIZATION_A as A,
  ORGANIZATION_B as B,
  ORGANIZATION_C as C,
  snapshot,
} from "./types.fixtures";
import type {
  AccessSnapshot,
  ResolvedAccessContext,
  StoreAccessRecord,
} from "./types";
import type { LoadedAccess } from "./repository";

function source(sameModule = false): AccessSnapshot {
  const base = snapshot();
  return snapshot({
    platformAdmin: null,
    staffProfiles: [],
    dbacGrant: null,
    memberships: base.memberships.map((m, index) => ({
      ...m,
      role: "viewer",
      storeMode: "selected",
      moduleMode: "selected",
      selectedStoreIds: [index + 1],
      selectedModuleIds: [
        index === 0 || sameModule ? "daily-sales" : "weekly-sales",
      ],
    })),
    organizationModuleApprovals: base.organizationModuleApprovals,
  });
}
function account(s = source()): ResolvedAccessContext {
  const result = resolveAccessContext(s, { kind: "account" });
  assert(result.ok);
  return result.value;
}
const stores = [currentStore(1, A), currentStore(2, B), currentStore(3, C)];
const daily = {
  moduleId: "daily-sales",
  action: "read",
  brandKey: "rusty_taco",
};
function loaded(s = source(), roster = stores): LoadedAccess {
  return {
    user: {
      id: 1,
      email: "synthetic@example.invalid",
      password_hash: null,
      role: "viewer",
      franchisee_id: null,
      is_active: true,
      authorization_version: 2,
    },
    snapshot: s,
    organizationNames: { [A]: "A", [B]: "B" },
    stores: roster.map((store) => ({
      ...store,
      storeKey: String(store.storeId),
      displayName: "Synthetic",
      isActive: true,
      comp: true,
      ownerFranchiseeId: null,
    })),
  };
}
const request = (
  path: string,
  query: Record<string, unknown> = {},
  header?: string,
) => ({
  path,
  baseUrl: "/api",
  method: "GET",
  query: query as Record<string, string>,
  headers: header === undefined ? {} : { "x-access-context": header },
});

test("account reporting never cross-products a module from one membership with another store", () => {
  const context = account();
  const d = resolveStoreScope(context, daily, stores);
  assert(d.ok);
  assert.deepEqual(
    d.value.windows.map((w) => w.storeId),
    [1],
  );
  const w = resolveStoreScope(
    context,
    { ...daily, moduleId: "weekly-sales" },
    stores,
  );
  assert(w.ok);
  assert.deepEqual(
    w.value.windows.map((v) => v.storeId),
    [2],
  );
  assert.equal(
    resolveStoreScope(context, { ...daily, requestedStoreIds: [1, 2] }, stores)
      .ok,
    false,
  );
  assert.equal(
    authorizeModuleOperation(context, { ...daily, action: "settings.update" })
      .ok,
    false,
  );
  assert.equal(authorizeDbacOperation(context, "read").ok, false);
});

test("requested stores are checked after the union and duplicates contribute no extra rows", () => {
  const context = account(source(true));
  const result = resolveStoreScope(
    context,
    { ...daily, requestedStoreIds: [2, 1, 2] },
    stores,
  );
  assert(result.ok);
  assert.deepEqual(result.value.windows, [
    { storeId: 1, startDate: null, endDateExclusive: null },
    { storeId: 2, startDate: null, endDateExclusive: null },
  ]);
  assert.equal(
    resolveStoreScope(context, { ...daily, requestedStoreIds: [3] }, stores).ok,
    false,
  );
  assert.equal(
    resolveStoreScope(context, { ...daily, requestedStoreIds: [] }, stores).ok,
    false,
  );
});

test("ownership windows union per store, merge adjacent periods, and preserve historical gaps", () => {
  const s = source(true);
  const overlapping = {
    ...s,
    memberships: s.memberships.map((m) => ({ ...m, selectedStoreIds: [1] })),
  };
  const history: StoreAccessRecord[] = [
    {
      storeId: 1,
      brandKey: "rusty_taco",
      ownershipRevision: 5,
      ownershipPeriods: [
        {
          organizationId: A,
          startDate: "2020-01-01",
          endDateExclusive: "2021-01-01",
          isCurrent: false,
          revision: 1,
        },
        {
          organizationId: C,
          startDate: "2021-01-01",
          endDateExclusive: "2022-01-01",
          isCurrent: false,
          revision: 1,
        },
        {
          organizationId: A,
          startDate: "2022-01-01",
          endDateExclusive: "2023-01-01",
          isCurrent: false,
          revision: 1,
        },
        {
          organizationId: B,
          startDate: "2023-01-01",
          endDateExclusive: "2024-01-01",
          isCurrent: false,
          revision: 1,
        },
        {
          organizationId: C,
          startDate: "2024-01-01",
          endDateExclusive: null,
          isCurrent: true,
          revision: 1,
        },
      ],
    },
  ];
  const result = resolveStoreScope(account(overlapping), daily, history);
  assert(result.ok);
  assert.deepEqual(result.value.windows, [
    { storeId: 1, startDate: "2020-01-01", endDateExclusive: "2021-01-01" },
    { storeId: 1, startDate: "2022-01-01", endDateExclusive: "2024-01-01" },
  ]);
  assert.equal(isStoreDateAuthorized(result.value, 1, "2021-06-01"), false);
  assert.equal(isStoreDateAuthorized(result.value, 1, "2024-01-01"), false);
  assert.equal(
    coversStoreDateRange(result.value, 1, {
      startDate: "2022-01-01",
      endDateExclusive: "2024-01-01",
    }),
    true,
  );
  assert.equal(
    coversStoreDateRange(result.value, 1, {
      startDate: "2020-01-01",
      endDateExclusive: "2024-01-01",
    }),
    false,
  );
});

test("corporate and franchisee overlap deduplicates while DBAC remains an independent grant", () => {
  const s = source(true);
  const base = snapshot();
  const combined = {
    ...s,
    staffProfiles: base.staffProfiles,
    dbacGrant: "read" as const,
  };
  const result = resolveStoreScope(account(combined), daily, stores);
  assert(result.ok);
  assert.equal(result.value.windows.length, 3);
  assert.equal(authorizeDbacOperation(account(combined), "read").ok, true);
  assert.equal(authorizeDbacOperation(account(combined), "manage").ok, false);
  const next = resolveStoreScope(
    account({ ...combined, memberships: [] }),
    daily,
    stores,
  );
  assert(next.ok);
  assert.deepEqual(next.value.windows, result.value.windows);
  assert.notEqual(next.value.fingerprint, result.value.fingerprint);
});

test("account bootstrap reports all modules with separate management organizations and no combined role", () => {
  const s = source();
  const owner = {
    ...s,
    memberships: s.memberships.map((m) =>
      m.organizationId === B
        ? {
            ...m,
            role: "owner" as const,
            storeMode: "all_eligible" as const,
            moduleMode: "all_approved" as const,
          }
        : m,
    ),
  };
  const result = buildV2RequestAuthContext(loaded(owner), request("/auth/me"));
  assert.equal(result.accessView?.selectedContext, "account");
  assert.equal(result.role, "viewer");
  assert.equal(result.accessView?.canManagePlatform, false);
  assert.equal(result.accessView?.canManageTeam, true);
  assert.deepEqual(result.accessView?.managementOrganizations, [
    { id: B, label: "B", role: "owner" },
  ]);
  assert.equal(
    authorizeMembershipRoleChange(account(owner), {
      organizationId: A,
      currentRole: null,
      nextRole: "viewer",
      targetUserId: 2,
    }).ok,
    false,
  );
  assert.deepEqual(result.accessibleStoreIdsByBrand.rusty_taco, [1, 2]);
});

test("account roster requires a granted module and rejects invalid explicit context headers", () => {
  for (const query of [
    { brand: "rusty_taco" },
    { brand: "rusty_taco", accessModule: "dbac-sales" },
    { brand: "rusty_taco", accessModule: ["daily-sales", "weekly-sales"] },
  ])
    assert.throws(() =>
      buildV2RequestAuthContext(loaded(), request("/stores", query)),
    );
  for (const [accessModule, ids] of [
    ["daily-sales", [1]],
    ["weekly-sales", [2]],
  ] as const) {
    const result = buildV2RequestAuthContext(
      loaded(),
      request("/stores", { brand: "rusty_taco", accessModule }),
    );
    assert.deepEqual(result.accessibleStoreIdsByBrand.rusty_taco, ids);
  }
  for (const header of ["", "invalid", "platform", `organization:${C}`])
    assert.throws(() =>
      buildV2RequestAuthContext(loaded(), request("/auth/me", {}, header)),
    );
});
