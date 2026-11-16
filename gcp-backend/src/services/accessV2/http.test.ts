import assert from "node:assert/strict";
import { test } from "node:test";
import { buildV2RequestAuthContext, IMPLEMENTED_ACCESS_ADAPTERS } from "./http";
import type { LoadedAccess } from "./repository";

const org = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const loaded = (): LoadedAccess => ({
  user: {
    id: 7,
    email: "test@example.invalid",
    password_hash: null,
    role: "admin",
    franchisee_id: 99,
    is_active: true,
    authorization_version: 2,
  },
  organizationNames: { [org]: "My business", [other]: "Other business" },
  stores: [
    {
      storeId: 10,
      storeKey: "0001",
      brandKey: "rusty_taco",
      displayName: "Mine",
      isActive: true,
      comp: true,
      ownerFranchiseeId: 1,
      ownershipRevision: 1,
      ownershipPeriods: [
        {
          organizationId: org,
          startDate: null,
          endDateExclusive: null,
          isCurrent: true,
          revision: 1,
        },
      ],
    },
    {
      storeId: 20,
      storeKey: "0002",
      brandKey: "rusty_taco",
      displayName: "Theirs",
      isActive: true,
      comp: true,
      ownerFranchiseeId: 2,
      ownershipRevision: 1,
      ownershipPeriods: [
        {
          organizationId: other,
          startDate: null,
          endDateExclusive: null,
          isCurrent: true,
          revision: 1,
        },
      ],
    },
  ],
  snapshot: {
    account: {
      userId: 7,
      isActive: true,
      authorizationVersion: 2,
      rolloutState: "v2_enforced",
      revision: 1,
    },
    platformAdmin: null,
    staffProfiles: [],
    dbacGrant: "read",
    dbacRevision: 1,
    organizations: [
      { id: org, isActive: true, revision: 1 },
      { id: other, isActive: true, revision: 1 },
    ],
    memberships: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        userId: 7,
        organizationId: org,
        role: "owner",
        status: "active",
        storeMode: "all_eligible",
        moduleMode: "all_approved",
        selectedStoreIds: [],
        selectedModuleIds: [],
        revision: 1,
      },
    ],
    organizationModuleApprovals: [
      {
        organizationId: org,
        brandKey: "rusty_taco",
        moduleId: "daily-sales",
        enabled: true,
        revision: 1,
      },
    ],
  },
});
function request(
  path: string,
  context?: string,
  method = "GET",
  query: Record<string, string> = {},
) {
  return {
    path,
    baseUrl: "/api",
    method,
    query,
    headers: context ? { "x-access-context": context } : {},
  };
}

test("bootstrap defaults to account reporting while preserving independent grant authority", () => {
  const result = buildV2RequestAuthContext(loaded(), request("/auth/me"));
  assert.equal(result.role, "viewer");
  assert.deepEqual(result.accessibleBrands, ["rusty_taco"]);
  assert.deepEqual(result.capabilities.sort(), [
    "analytics.read",
    "dbac.sales.read",
  ]);
  assert.deepEqual(
    result.accessView?.contexts.map((c) => c.key),
    ["dbac", `organization:${org}`],
  );
  assert.equal(result.accessView?.selectedContext, "account");
});

test("an old-cookie owner has only their business roster, no implicit platform or DBAC authority", () => {
  const own = `organization:${org}`;
  const result = buildV2RequestAuthContext(
    loaded(),
    request("/stores", own, "GET", { brand: "rusty_taco" }),
  );
  assert.deepEqual(result.accessibleStoreIdsByBrand.rusty_taco, [10]);
  assert.deepEqual(result.accessibleStoreIdNumsByBrand.rusty_taco, [1]);
  assert.equal(result.hasCapability("store_profiles.tags.edit"), false);
  assert.equal(result.hasCapability("dbac.sales.read"), false);
  assert.equal(result.accessView?.canManageTeam, true);
  assert.throws(
    () =>
      buildV2RequestAuthContext(loaded(), request("/rusty/plum/settings", own)),
    /cannot access/,
  );
  assert.throws(
    () =>
      buildV2RequestAuthContext(
        loaded(),
        request("/stores", `organization:${other}`, "GET", {
          brand: "rusty_taco",
        }),
      ),
    /cannot access/,
  );
});

test("missing context, foreign brands, forged platform context and unclassified routes fail closed", () => {
  for (const req of [
    request("/stores", undefined, "GET", { brand: "rusty_taco" }),
    request("/stores", `organization:${org}`, "GET", {
      brand: "dunn_brothers",
    }),
    request("/stores", "platform", "GET", { brand: "rusty_taco" }),
    request("/something-new", `organization:${org}`),
  ])
    assert.throws(() => buildV2RequestAuthContext(loaded(), req));
});

test("permission alone cannot open a data operation before its adapter is validated", () => {
  const wasReady = IMPLEMENTED_ACCESS_ADAPTERS.delete("daily-sales");
  try {
    assert.throws(
      () =>
        buildV2RequestAuthContext(
          loaded(),
          request("/rusty/kpis", `organization:${org}`),
        ),
      (e: unknown) => (e as { code: string }).code === "MODULE_NOT_READY",
    );
  } finally {
    if (wasReady) IMPLEMENTED_ACCESS_ADAPTERS.add("daily-sales");
  }
});

test("global inactivity and absent enforcement records override every context", () => {
  const inactive = loaded();
  inactive.snapshot = {
    ...inactive.snapshot,
    account: { ...inactive.snapshot.account, isActive: false },
  };
  assert.throws(() => buildV2RequestAuthContext(inactive, request("/auth/me")));
  const missing = loaded();
  missing.snapshot = {
    ...missing.snapshot,
    account: { ...missing.snapshot.account, rolloutState: null },
  };
  assert.throws(() => buildV2RequestAuthContext(missing, request("/auth/me")));
});

test("revoked explicit context is rejected; account bootstrap retains only remaining grants", () => {
  const value = loaded();
  value.snapshot = { ...value.snapshot, memberships: [] };
  assert.throws(() =>
    buildV2RequestAuthContext(
      value,
      request("/auth/me", `organization:${org}`),
    ),
  );
  const result = buildV2RequestAuthContext(value, request("/auth/me"));
  assert.equal(result.accessView?.selectedContext, "account");
  assert.deepEqual(result.accessibleBrands, []);
  assert.deepEqual(
    result.accessView?.contexts.map((c) => c.key),
    ["dbac"],
  );
});
