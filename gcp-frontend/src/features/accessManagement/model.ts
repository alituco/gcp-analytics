export type Role = "owner" | "admin" | "viewer";
export type Membership = {
  id: string;
  user_id: string;
  email: string;
  role: Role;
  status: "active" | "suspended" | "revoked";
  account_active: boolean;
  store_mode: "selected" | "all_eligible";
  module_mode: "selected" | "all_approved";
  selected_store_ids: number[];
  selected_module_ids: string[];
  revision: string;
};
export type Organization = {
  id: string;
  name: string;
  is_active: boolean;
  revision: string;
};
export type Franchisee = {
  id: number;
  name: string;
  isActive: boolean;
  organizationId: string | null;
  grantable: boolean;
  unavailableReason?: "inactive" | "no_ownership_evidence" | "access_suspended";
  currentStoreCount: number;
  historicalStoreCount: number;
};
export function showFranchiseeInAccess(franchisee: Franchisee): boolean {
  return Boolean(
    franchisee.organizationId ||
    franchisee.currentStoreCount ||
    franchisee.historicalStoreCount,
  );
}
export function franchiseeStatus(franchisee: Franchisee): string {
  if (!franchisee.isActive || franchisee.unavailableReason === "inactive")
    return "Inactive franchisee";
  if (franchisee.unavailableReason === "access_suspended")
    return "Access suspended";
  if (!franchisee.grantable) return "No confirmed store ownership";
  return `${franchisee.currentStoreCount} assigned ${franchisee.currentStoreCount === 1 ? "store" : "stores"}${franchisee.historicalStoreCount ? ` · ${franchisee.historicalStoreCount} with historical access` : ""}`;
}
export type ModuleDefinition = {
  franchiseeEligible: boolean;
  corporateEligible: boolean;
  corporateEligibleByBrand?: Record<string, boolean | "selected">;
  readiness: Record<string, string>;
  actions: string[];
};
export type Store = {
  id: string;
  store_key: string;
  brand_key: string;
  display_name: string;
  is_active: boolean;
  owner_franchisee_id?: number | string | null;
  ownership_revision?: string;
  ownership_periods?: {
    organization_id: string;
    start_business_date: string | null;
    end_business_date: string | null;
    is_current: boolean;
  }[];
};
export type Invitation = {
  id: string;
  email: string;
  target_role: Role | null;
  target_kind?: "organization" | "staff";
  status: string;
  expires_at: string;
  revision: string;
  organization_id?: string | null;
  organization_name?: string | null;
  franchisee_id?: number | string | null;
  store_mode?: "selected" | "all_eligible";
  module_mode?: "selected" | "all_approved";
  selected_store_ids?: number[];
  selected_module_ids?: string[];
  staff_profile_kind?: "corporate_viewer" | "custom_staff" | null;
  staff_brand_mode?: "all" | "selected" | null;
  staff_brand_keys?: string[] | null;
  staff_module_grants?: { moduleId: string; action: string }[] | null;
  staff_dbac_access?: "read" | "manage" | null;
};
export type OverviewMembership = Membership & {
  organization_id: string;
  organization_name: string;
  franchisee_id: number | string | null;
  organization_active: boolean;
  franchisee_active: boolean | null;
};
export type User = {
  id: string;
  email: string;
  is_active: boolean;
  authorization_version: number;
  access_revision: string;
  platform_admin: boolean;
  platform_revision: string | null;
  dbac_access: "read" | "manage" | null;
  dbac_revision: string | null;
};
export type StaffProfile = {
  id: string;
  user_id: string;
  profile_kind: "corporate_viewer" | "custom_staff";
  brand_mode: "all" | "selected";
  is_active: boolean;
  revision: string;
  brands: string[];
  grants: { moduleId: string; action: string }[];
};
export type Team = {
  organization: Omit<Organization, "id"> & { id: string | null };
  members: Membership[];
  invitations: Invitation[];
  modules: {
    brand_key: string;
    module_id: string;
    enabled: boolean;
    revision: string;
  }[];
  stores: Store[];
};
export type Overview = {
  memberships?: OverviewMembership[];
  brandModules: {
    revision: number;
    approvals: {
      brand_key: string;
      module_id: string;
      enabled: boolean;
      revision: number | string;
    }[];
  };
  users: User[];
  organizations: Organization[];
  franchisees: Franchisee[];
  stores: Store[];
  staffProfiles: StaffProfile[];
  brands: { brand_key: string; display_name: string }[];
  modules: Record<string, ModuleDefinition>;
  invitations?: Invitation[];
  audit: {
    id: string;
    action: string;
    target_type: string;
    target_id: string;
    reason: string;
    created_at: string;
  }[];
};
export const MODULE_NAMES: Record<string, string> = {
  "daily-sales": "Daily Sales",
  "weekly-sales": "Weekly Sales",
  "hourly-sales": "Hourly Sales",
  "dunn-hot-cold-analysis": "Dunn Hot/Cold Analysis",
  "store-profiles": "Store Profiles",
  "franchisee-score-card": "Franchisee Score Card",
  "rusty-plum-labor-report": "Labor Reports",
  royalty: "Royalty & Ad Fund",
  "ezcater-overview": "ezCater Overview",
  "reciprofity-recipes": "Recipe Viewer",
  "dunn-historical-checks": "Dunn QU Checks",
  "item-sales": "Item Sales",
  "cogs-items": "COGS Item Pricing",
  "daily-reports": "Daily Reports",
  "site-zeus": "SiteZeus",
};
export const moduleName = (id: string) => MODULE_NAMES[id] ?? id;
export const roleName = (role: Role) =>
  ({ owner: "Owner", admin: "Admin", viewer: "Viewer" })[role];
export function canManageMember(
  actorRole: "platform" | Role,
  target: Role,
): boolean {
  return (
    actorRole === "platform" ||
    (actorRole === "owner" && target !== "owner") ||
    (actorRole === "admin" && target === "viewer")
  );
}
export type MembershipDraft = {
  role: Role;
  status: "active" | "suspended" | "revoked";
  storeMode: "selected" | "all_eligible";
  moduleMode: "selected" | "all_approved";
  selectedStoreIds: number[];
  selectedModuleIds: string[];
};
export function membershipBody(draft: MembershipDraft) {
  const broad = draft.role !== "viewer";
  return {
    role: draft.role,
    status: draft.status,
    storeMode: broad ? "all_eligible" : draft.storeMode,
    moduleMode: broad ? "all_approved" : draft.moduleMode,
    selectedStoreIds:
      !broad && draft.storeMode === "selected" ? draft.selectedStoreIds : [],
    selectedModuleIds:
      !broad && draft.moduleMode === "selected" ? draft.selectedModuleIds : [],
  };
}
export function scopeSummary(
  draft: MembershipDraft,
  stores: Store[],
): string[] {
  const body = membershipBody(draft);
  return [
    roleName(draft.role),
    body.storeMode === "all_eligible"
      ? "All current and future stores for this franchisee"
      : body.selectedStoreIds.length
        ? `Stores: ${body.selectedStoreIds.map((id) => stores.find((store) => Number(store.id) === id)?.display_name ?? String(id)).join(", ")}`
        : "No store access",
    body.moduleMode === "all_approved"
      ? "All current and future reports available for this franchisee"
      : body.selectedModuleIds.length
        ? `Reports: ${body.selectedModuleIds.map(moduleName).join(", ")}`
        : "No module access",
    "Reports and downloads only; ownership dates still apply.",
  ];
}
export function invitationFragmentUrl(origin: string, token: string): string {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token))
    throw new Error("Invalid invitation link");
  const url = new URL("/invite", origin);
  url.hash = `token=${token}`;
  return url.toString();
}
export function managementError(status: number): string {
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 403)
    return "You no longer have permission for this change. Refresh your access.";
  if (status === 409)
    return "Access changed while you were editing. Refresh and review the latest settings.";
  if (status === 400)
    return "Check the role, scope and required fields before trying again.";
  return "Access settings are temporarily unavailable. Please try again.";
}
