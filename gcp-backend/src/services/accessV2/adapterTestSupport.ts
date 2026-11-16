import type { AccessExecution } from "./runtime";
import type { StoreDateWindow } from "./types";

/** Synthetic request fixture only. Never derives an identity from application env. */
export function adapterExecution(
  brandKey = "rusty_taco",
  windows?: readonly StoreDateWindow[],
): AccessExecution {
  const firstStore = brandKey === "rusty_taco" ? 11 : 21;
  return {
    context: {
      kind: "platform",
      userId: 1,
      contextKey: "fixture",
      revision: "1",
    },
    operation: {
      kind: "module",
      operationId: "fixture",
      moduleId: "daily-sales",
      action: "read",
      brandKey,
      scopeAdapter: "daily-sales",
    },
    scopes: {
      [brandKey]: {
        userId: 1,
        contextKey: "fixture",
        moduleId: "daily-sales",
        action: "read",
        brandKey,
        fingerprint: `${brandKey}:fixture`,
        windows: windows ?? [
          {
            storeId: firstStore,
            startDate: "2026-11-03",
            endDateExclusive: "2026-11-07",
          },
        ],
      },
    },
    loaded: {
      user: {
        id: 1,
        email: "fixture@example.test",
        role: "viewer",
        is_active: true,
        password_hash: null,
        franchisee_id: null,
      },
      snapshot: {
        account: {
          userId: 1,
          isActive: true,
          authorizationVersion: 2,
          rolloutState: "v2_enforced",
          revision: 1,
        },
        platformAdmin: null,
        organizations: [],
        memberships: [],
        brandModuleApprovals: [],
        brandModulesRevision: 1,
        staffProfiles: [],
        dbacGrant: null,
        dbacRevision: 0,
      },
      organizationNames: {},
      stores: [11, 12, 21, 22].map((storeId) => ({
        storeId,
        storeKey: String(storeId % 10),
        brandKey: storeId < 20 ? "rusty_taco" : "dunn_brothers",
        displayName: `Fixture store ${storeId}`,
        isActive: true,
        comp: true,
        ownerFranchiseeId: 1,
        ownershipRevision: 1,
        ownershipPeriods: [],
      })),
    },
  };
}
