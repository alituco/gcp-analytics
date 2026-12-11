import {
  canManageMember,
  moduleName,
  type Invitation,
  type Membership,
  type MembershipDraft,
  type Role,
  type Team,
} from "./model";

export const TEAM_ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner:
    "All franchisee stores and approved reports. Can manage admins and viewers. Appointed by GCP.",
  admin:
    "All franchisee stores and approved reports. Can invite and manage viewers.",
  viewer:
    "Only the stores and approved reports assigned to them. No team management.",
};

export function assignableTeamRoles(actorRole: "platform" | Role): Role[] {
  if (actorRole === "platform") return ["owner", "admin", "viewer"];
  if (actorRole === "owner") return ["admin", "viewer"];
  return actorRole === "admin" ? ["viewer"] : [];
}

export function canEditTeamMember(
  actorRole: "platform" | Role,
  member: Membership,
  actorUserId?: string | number,
): boolean {
  return (
    canManageMember(actorRole, member.role) &&
    (actorRole === "platform" || String(member.user_id) !== String(actorUserId))
  );
}

export function memberDraft(member: Membership, team: Team): MembershipDraft {
  const modules = new Set(
    team.modules
      .filter((module) => module.enabled)
      .map((module) => module.module_id),
  );
  return {
    role: member.role,
    status: member.status,
    storeMode: member.store_mode,
    moduleMode: member.module_mode,
    selectedStoreIds: member.selected_store_ids
      .map(Number)
      .filter((id) => team.stores.some((store) => Number(store.id) === id)),
    selectedModuleIds: member.selected_module_ids.filter((id) =>
      modules.has(id),
    ),
  };
}

export function teamScopeText(
  member: Membership,
  team: Team,
): [string, string] {
  if (!member.account_active) return ["No current access", "Account disabled"];
  if (member.status === "revoked")
    return ["No current access", "Removed from this team"];
  if (member.status === "suspended")
    return ["No current access", "Membership suspended"];
  if (!team.organization.is_active)
    return ["No current access", "Franchisee access suspended"];
  const broad = member.role !== "viewer";
  const stores =
    broad || member.store_mode === "all_eligible"
      ? "All current and future stores"
      : member.selected_store_ids
          .map(
            (id) =>
              team.stores.find((store) => String(store.id) === String(id))
                ?.display_name ?? `Store ${id}`,
          )
          .join(", ") || "No stores";
  const modules = new Set(
    team.modules
      .filter((module) => module.enabled)
      .map((module) => module.module_id),
  );
  const reports =
    broad || member.module_mode === "all_approved"
      ? "All current and future approved reports"
      : member.selected_module_ids
          .filter((id) => modules.has(id))
          .map(moduleName)
          .join(", ") || "No enabled reports";
  return [stores, reports];
}

export function teamScopeIsValid(draft: MembershipDraft): boolean {
  return (
    draft.role !== "viewer" ||
    ((draft.storeMode === "all_eligible" ||
      draft.selectedStoreIds.length > 0) &&
      (draft.moduleMode === "all_approved" ||
        draft.selectedModuleIds.length > 0))
  );
}

export function invitationScopeText(
  invite: Invitation,
  team: Team,
): [string, string] {
  if (!invite.target_role || !invite.store_mode || !invite.module_mode)
    return ["Assigned on acceptance", ""];
  return teamScopeText(
    {
      id: invite.id,
      user_id: "",
      email: invite.email,
      role: invite.target_role,
      status: "active",
      account_active: true,
      revision: invite.revision,
      store_mode: invite.store_mode,
      module_mode: invite.module_mode,
      selected_store_ids: invite.selected_store_ids ?? [],
      selected_module_ids: invite.selected_module_ids ?? [],
    },
    team,
  );
}
