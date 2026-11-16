/** Server-owned authorization inputs. Never deserialize these from request bodies. */
export type RolloutState = "legacy" | "v2_enforced" | "blocked";
export type AccountAccess = Readonly<{
  userId: number;
  isActive: boolean;
  authorizationVersion: 1 | 2;
  rolloutState: RolloutState | null;
  revision: number;
}>;
export type MembershipRole = "owner" | "admin" | "viewer";
export type ContextSelection =
  | Readonly<{ kind: "account" | "platform" | "staff" | "dbac" }>
  | Readonly<{ kind: "organization"; id: string }>;
export type ModuleGrant = Readonly<{ moduleId: string; action: string }>;
export type OrganizationAccess = Readonly<{
  id: string;
  isActive: boolean;
  revision: number;
}>;
export type MembershipAccess = Readonly<{
  id: string;
  userId: number;
  organizationId: string;
  role: MembershipRole;
  status: "active" | "suspended" | "revoked";
  storeMode: "selected" | "all_eligible";
  moduleMode: "selected" | "all_approved";
  selectedStoreIds: readonly number[];
  selectedModuleIds: readonly string[];
  revision: number;
}>;
export type OrganizationModuleApproval = Readonly<{
  organizationId: string;
  brandKey: string;
  moduleId: string;
  enabled: boolean;
  revision: number;
}>;
export type StaffAccessProfile = Readonly<{
  id: string;
  userId: number;
  profileKind: "corporate_viewer" | "custom_staff";
  brandMode: "all" | "selected";
  brandKeys: readonly string[];
  moduleGrants: readonly ModuleGrant[];
  isActive: boolean;
  revision: number;
}>;
export type AccessSnapshot = Readonly<{
  account: AccountAccess;
  platformAdmin: Readonly<{ isActive: boolean; revision: number }> | null;
  organizations: readonly OrganizationAccess[];
  memberships: readonly MembershipAccess[];
  organizationModuleApprovals: readonly OrganizationModuleApproval[];
  staffProfiles: readonly StaffAccessProfile[];
  dbacGrant: "read" | "manage" | null;
  dbacRevision: number;
}>;
export type DenialReason =
  | "inactive_account"
  | "blocked_account"
  | "legacy_account"
  | "invalid_snapshot"
  | "context_required"
  | "context_forbidden"
  | "unknown_module"
  | "action_forbidden"
  | "brand_forbidden"
  | "module_unavailable"
  | "module_forbidden"
  | "invalid_filter"
  | "no_store_access"
  | "store_forbidden"
  | "invalid_ownership"
  | "scope_adapter_required"
  | "delegation_forbidden";
export type AccessDecision<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; reason: DenialReason }>;
type ContextBase = Readonly<{
  userId: number;
  contextKey: string;
  revision: string;
}>;
export type ScopedAccessContext = ContextBase &
  (
    | Readonly<{ kind: "platform" }>
    | Readonly<{
        kind: "organization";
        organization: OrganizationAccess;
        membership: MembershipAccess;
        moduleApprovals: readonly OrganizationModuleApproval[];
      }>
    | Readonly<{ kind: "staff"; profile: StaffAccessProfile }>
    | Readonly<{ kind: "dbac"; level: "read" | "manage" }>
  );
/** Reporting combines independently resolved grants, never flattened roles. */
export type ResolvedAccessContext =
  | ScopedAccessContext
  | (ContextBase &
      Readonly<{ kind: "account"; contexts: readonly ScopedAccessContext[] }>);
export type ModuleOperation = Readonly<{
  moduleId: string;
  action: string;
  brandKey?: string;
}>;
/** Null here means an authorized unbounded endpoint, NOT an unknown date. */
export type DateWindow = Readonly<{
  startDate: string | null;
  endDateExclusive: string | null;
}>;
export type OwnershipPeriod = Readonly<{
  organizationId: string;
  startDate: string | null;
  endDateExclusive: string | null;
  isCurrent: boolean;
  revision: number;
}>;
export type StoreAccessRecord = Readonly<{
  storeId: number;
  brandKey: string;
  ownershipRevision: number;
  /** Source pointer binding also invalidates scopes before a ledger exists. */
  ownershipSource?: Readonly<{
    franchiseeId: number | null;
    isActive: boolean;
  }>;
  ownershipPeriods: readonly OwnershipPeriod[];
}>;
export type StoreDateWindow = DateWindow & Readonly<{ storeId: number }>;
export type StoreScopeRequest = ModuleOperation &
  Readonly<{
    /** Omitted = all authorized stores; explicitly empty = no access. */
    requestedStoreIds?: readonly number[];
    dateRange?: DateWindow;
  }>;
export type AuthorizedStoreScope = Readonly<{
  userId: number;
  contextKey: string;
  moduleId: string;
  action: string;
  brandKey: string;
  windows: readonly StoreDateWindow[];
  fingerprint: string;
}>;
