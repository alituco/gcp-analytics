import { CORPORATE_REPORTING_GRANTS } from "./manifest";
import type {
  AccessSnapshot,
  MembershipRole,
  ResolvedAccessContext,
  StoreAccessRecord,
} from "./types";
import { resolveAccessContext } from "./policy";

export const ORGANIZATION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ORGANIZATION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const ORGANIZATION_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

export function snapshot(
  overrides: Partial<AccessSnapshot> = {},
): AccessSnapshot {
  return {
    account: {
      userId: 1,
      isActive: true,
      authorizationVersion: 2,
      rolloutState: "v2_enforced",
      revision: 1,
    },
    platformAdmin: { isActive: true, revision: 1 },
    organizations: [ORGANIZATION_A, ORGANIZATION_B].map((id) => ({
      id,
      isActive: true,
      revision: 1,
    })),
    memberships: [
      {
        id: "membership-a",
        organizationId: ORGANIZATION_A,
        userId: 1,
        role: "viewer",
        status: "active",
        storeMode: "selected",
        selectedStoreIds: [1],
        moduleMode: "selected",
        selectedModuleIds: ["daily-sales"],
        revision: 1,
      },
      {
        id: "membership-b",
        organizationId: ORGANIZATION_B,
        userId: 1,
        role: "owner",
        status: "active",
        storeMode: "all_eligible",
        selectedStoreIds: [],
        moduleMode: "all_approved",
        selectedModuleIds: [],
        revision: 1,
      },
    ],
    organizationModuleApprovals: [ORGANIZATION_A, ORGANIZATION_B].flatMap(
      (organizationId) =>
        [
          "daily-sales",
          "weekly-sales",
          "hourly-sales",
          "dunn-hot-cold-analysis",
        ].map((moduleId) => ({
          organizationId,
          moduleId,
          brandKey: "rusty_taco",
          enabled: true,
          revision: 1,
        })),
    ),
    staffProfiles: [
      {
        id: "staff-1",
        userId: 1,
        profileKind: "corporate_viewer",
        brandMode: "selected",
        brandKeys: ["rusty_taco"],
        moduleGrants: CORPORATE_REPORTING_GRANTS,
        isActive: true,
        revision: 1,
      },
    ],
    dbacGrant: "manage",
    dbacRevision: 1,
    ...overrides,
  };
}

export function organizationContext(
  role: MembershipRole = "owner",
  overrides: Partial<AccessSnapshot> = {},
): ResolvedAccessContext {
  const initial = snapshot();
  const result = resolveAccessContext(
    snapshot({
      ...initial,
      memberships: initial.memberships.map((membership) =>
        membership.organizationId === ORGANIZATION_A
          ? {
              ...membership,
              role,
              storeMode: role === "viewer" ? "selected" : "all_eligible",
              moduleMode: role === "viewer" ? "selected" : "all_approved",
            }
          : membership,
      ),
      ...overrides,
    }),
    { kind: "organization", id: ORGANIZATION_A },
  );
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

export function currentStore(
  storeId: number,
  organizationId = ORGANIZATION_A,
  brandKey = "rusty_taco",
): StoreAccessRecord {
  return {
    storeId,
    brandKey,
    ownershipRevision: 1,
    ownershipPeriods: [
      {
        organizationId,
        startDate: "2022-01-01",
        endDateExclusive: null,
        isCurrent: true,
        revision: 1,
      },
    ],
  };
}
