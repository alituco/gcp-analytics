import {
  moduleName,
  roleName,
  type Overview,
  type OverviewMembership,
  type StaffProfile,
  type User,
} from "./model";

/** Stored grants can outlive a module's corporate eligibility. */
export function corporateGrants(
  grants: StaffProfile["grants"],
  modules: Overview["modules"],
): StaffProfile["grants"] {
  return grants.filter((grant) => {
    const definition = Object.hasOwn(modules, grant.moduleId)
      ? modules[grant.moduleId]
      : undefined;
    return (
      definition?.corporateEligible === true &&
      (grant.action === "read" || grant.action === "export") &&
      definition.actions.includes(grant.action)
    );
  });
}

export type StaffDraft = {
  profileKind: "corporate_viewer" | "custom_staff";
  brandMode: "all" | "selected";
  brandKeys: string[];
  moduleGrants: StaffProfile["grants"];
  isActive: boolean;
};
export const staffDraft = (
  modules: Overview["modules"],
  profile?: StaffProfile,
): StaffDraft => ({
  profileKind: profile?.profile_kind ?? "corporate_viewer",
  brandMode: profile?.brand_mode ?? "selected",
  brandKeys: profile?.brands ?? [],
  moduleGrants: corporateGrants(profile?.grants ?? [], modules),
  isActive: profile?.is_active ?? true,
});

const recipes = "reciprofity-recipes";
const recipeScope =
  "Can view the full MOOYAH recipe catalog, including ingredients, costs and history. Can create, duplicate and edit recipes and resolve all recipe flags.";

function staffReportScope(draft: StaffDraft, modules: Overview["modules"]) {
  const reads = new Set(
    draft.moduleGrants
      .filter((g) => g.action === "read")
      .map((g) => g.moduleId),
  );
  const mooyah =
    draft.brandMode === "selected" && draft.brandKeys.includes("mooyah");
  const available =
    mooyah && draft.profileKind === "corporate_viewer"
      ? Object.keys(modules).filter((id) => {
          const definition = modules[id];
          return (
            definition.corporateEligible &&
            definition.corporateEligibleByBrand?.mooyah === "selected" &&
            definition.readiness.mooyah === "ready" &&
            definition.actions.includes("read")
          );
        })
      : [];
  const mooyahReads = available.filter((id) => reads.has(id));
  return {
    reads,
    mooyah,
    available,
    mooyahReads,
    mooyahRecipes: mooyahReads.includes(recipes),
    mooyahReports: mooyahReads.filter((id) => id !== recipes),
    mooyahOnly: mooyah && draft.brandKeys.length === 1,
    warning: mooyah && !mooyahReads.length,
  };
}

// Grants are shared across the profile. Keep prior choices visible for
// removal even when they no longer apply to the selected brand.
export function staffReports(draft: StaffDraft, modules: Overview["modules"]) {
  const { reads, mooyah, available, mooyahOnly, mooyahRecipes, warning } =
    staffReportScope(draft, modules);
  const selected = [
    ...new Set(
      corporateGrants(draft.moduleGrants, modules).map((g) => g.moduleId),
    ),
  ];
  const options = Object.entries(modules)
    .filter(
      ([id, definition]) =>
        definition.corporateEligible &&
        (!mooyahOnly || available.includes(id) || selected.includes(id)),
    )
    .map(([id, definition]) => {
      let label =
        id === recipes && available.includes(id) ? "Recipes" : moduleName(id);
      if (mooyah && !available.includes(id))
        label += " (unavailable for MOOYAH)";
      else if (selected.includes(id) && !reads.has(id))
        label += " (export only)";
      else if (!Object.values(definition.readiness).includes("ready"))
        label += " (not available yet)";
      return { value: id, label };
    });
  const notices: string[] = [];
  if (mooyah) {
    if (draft.profileKind !== "corporate_viewer")
      notices.push(
        "Select Corporate Viewer under Advanced profile settings to give access to MOOYAH.",
      );
    else if (!available.length)
      notices.push("No MOOYAH reports are available.");
    else {
      const reports = available.filter((id) => id !== recipes);
      if (reports.length) {
        const names = new Intl.ListFormat("en").format(reports.map(moduleName));
        notices.push(
          `MOOYAH supports ${names}. Each selected report includes all reporting stores, including franchisees.`,
        );
      }
      if (mooyahRecipes) notices.push(recipeScope);
      else if (available.includes(recipes))
        notices.push(
          "Selecting Recipes allows editing MOOYAH recipes and resolving flags.",
        );
      if (warning)
        notices.push(
          available.includes(recipes)
            ? "No MOOYAH reports or recipes are selected."
            : "No MOOYAH reports are selected for viewing.",
        );
    }
  }
  return {
    selected,
    options,
    label: available.includes(recipes) ? "Reports and recipes" : "Reports",
    notice: notices.join(" "),
    warning,
  };
}

export type PeopleFilter =
  | "all"
  | "staff"
  | "franchisees"
  | "invited"
  | "disabled";

export function membershipsFor(
  overview: Overview,
  userId: string,
): OverviewMembership[] {
  return (overview.memberships ?? []).filter(
    (member) => String(member.user_id) === String(userId),
  );
}

export function memberIsEffective(member: OverviewMembership): boolean {
  return (
    member.account_active &&
    member.status === "active" &&
    member.organization_active &&
    member.franchisee_active === true
  );
}

export function personPresentation(user: User, overview: Overview) {
  const profile = overview.staffProfiles.find(
    (p) => String(p.user_id) === String(user.id),
  );
  const reporting = profile?.is_active
    ? staffReportScope(staffDraft(overview.modules, profile), overview.modules)
    : null;
  const memberships = membershipsFor(overview, user.id);
  const effective = memberships.filter(memberIsEffective);
  const isStaff = Boolean(user.platform_admin || profile || user.dbac_access);
  const roles: string[] = [];
  if (user.platform_admin) roles.push("Platform admin");
  if (profile?.is_active)
    roles.push(
      profile.profile_kind === "corporate_viewer"
        ? "Corporate viewer"
        : "Custom staff",
    );
  if (user.dbac_access)
    roles.push(user.dbac_access === "manage" ? "DBAC manager" : "DBAC viewer");
  for (const member of effective)
    if (!roles.includes(roleName(member.role)))
      roles.push(roleName(member.role));
  const descriptions: string[] = [];
  if (!user.is_active)
    descriptions.push(
      "This account is disabled. Sign-in and all access are blocked.",
    );
  else if (user.authorization_version !== 2)
    descriptions.push(
      "This account needs its reviewed access setup before permissions can be assigned.",
    );
  else {
    if (user.platform_admin)
      descriptions.push(
        "Can manage all people, franchisees, reports, and settings.",
      );
    if (profile?.is_active && reporting) {
      const brands =
        profile.brand_mode === "all"
          ? "all current and future brands except MOOYAH"
          : profile.brands
              .map(
                (key) =>
                  overview.brands.find((b) => b.brand_key === key)
                    ?.display_name ?? key,
              )
              .join(", ") || "no brands";
      const count = reporting.mooyahOnly
        ? reporting.mooyahReports.length
        : reporting.reads.size;
      if (!reporting.mooyahOnly || count)
        descriptions.push(
          `Can view ${count} assigned ${count === 1 ? "report" : "reports"} for ${brands}, where available.`,
        );
      if (reporting.warning)
        descriptions.push(
          "No MOOYAH reports are available through this profile.",
        );
      else if (!reporting.mooyahOnly && reporting.mooyahReports.length)
        descriptions.push(
          `MOOYAH includes ${reporting.mooyahReports.map(moduleName).join(", ")}.`,
        );
      if (reporting.mooyahRecipes) descriptions.push(recipeScope);
    }
    if (effective.length)
      descriptions.push(
        `Has franchisee access through ${effective.map((m) => `${m.organization_name} (${roleName(m.role).toLowerCase()})`).join(", ")}.`,
      );
    if (user.dbac_access)
      descriptions.push(
        user.dbac_access === "manage"
          ? "Can manage DBAC sales."
          : "Can view DBAC sales.",
      );
    if (!descriptions.length)
      descriptions.push("No active staff or franchisee access is assigned.");
  }
  const brandKeys = new Set<string>();
  if (user.is_active && user.authorization_version === 2) {
    if (user.platform_admin)
      overview.brands.forEach((b) => brandKeys.add(b.brand_key));
    else if (profile?.is_active && reporting) {
      const keys =
        profile.brand_mode === "all"
          ? overview.brands.map((b) => b.brand_key)
          : profile.brands;
      for (const key of keys)
        if (key !== "mooyah" || reporting.mooyahReads.length)
          brandKeys.add(key);
    }
    for (const member of effective)
      for (const store of overview.stores) {
        const owned =
          member.franchisee_id != null &&
          store.owner_franchisee_id != null &&
          Number(store.owner_franchisee_id) === Number(member.franchisee_id);
        const historical = store.ownership_periods?.some(
          (p) =>
            p.organization_id === member.organization_id &&
            !p.is_current &&
            p.start_business_date &&
            p.end_business_date,
        );
        if (
          (owned || historical) &&
          (member.store_mode === "all_eligible" ||
            member.selected_store_ids.map(Number).includes(Number(store.id)))
        )
          brandKeys.add(store.brand_key);
      }
  }
  return {
    profile,
    memberships,
    isStaff,
    roles,
    summary: descriptions.join(" "),
    brandKeys: [...brandKeys],
    franchiseeNames: [...new Set(memberships.map((m) => m.organization_name))],
  };
}

export function filterPeople(
  overview: Overview,
  filter: PeopleFilter,
  query: string,
): User[] {
  const needle = query.trim().toLowerCase();
  if (filter === "invited") return [];
  return overview.users.filter((user) => {
    const p = personPresentation(user, overview);
    if (filter === "staff" && !p.isStaff) return false;
    if (filter === "franchisees" && !p.memberships.length) return false;
    if (filter === "disabled" && user.is_active) return false;
    return (
      !needle ||
      [
        user.email,
        ...p.roles,
        ...p.franchiseeNames,
        ...p.brandKeys.map(
          (key) =>
            overview.brands.find((b) => b.brand_key === key)?.display_name ??
            key,
        ),
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    );
  });
}

export function membershipScope(member: OverviewMembership): string {
  if (!member.account_active) return "Account disabled";
  if (member.status !== "active")
    return member.status === "revoked"
      ? "Membership removed"
      : "Membership suspended";
  if (!member.organization_active || !member.franchisee_active)
    return "Franchisee access suspended";
  if (member.role !== "viewer")
    return "All assigned stores · all available reports";
  return `${member.store_mode === "all_eligible" ? "All current and future stores" : `${member.selected_store_ids.length} selected stores`} · ${member.module_mode === "all_approved" ? "All current and future approved reports" : member.selected_module_ids.map(moduleName).join(", ") || "No reports"}`;
}

export function initials(email: string): string {
  return email
    .split("@")[0]
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 2)
    .toUpperCase();
}
