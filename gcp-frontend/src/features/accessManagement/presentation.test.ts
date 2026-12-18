import assert from "node:assert/strict";
import test from "node:test";
import {
  corporateGrants,
  filterPeople,
  memberIsEffective,
  membershipScope,
  membershipsFor,
  personPresentation,
  staffDraft,
  staffReports,
} from "./presentation";
import type { Overview, OverviewMembership, StaffProfile, User } from "./model";

const user = (id: string, extra: Partial<User> = {}): User => ({
  id,
  email: `person${id}@example.invalid`,
  is_active: true,
  authorization_version: 2,
  access_revision: "1",
  platform_admin: false,
  platform_revision: null,
  dbac_access: null,
  dbac_revision: null,
  ...extra,
});
const member = (
  extra: Partial<OverviewMembership> = {},
): OverviewMembership => ({
  id: "membership-a",
  user_id: "1",
  email: "person1@example.invalid",
  role: "viewer",
  status: "active",
  account_active: true,
  store_mode: "selected",
  module_mode: "selected",
  selected_store_ids: [1],
  selected_module_ids: ["daily-sales"],
  revision: "1",
  organization_id: "organization-a",
  organization_name: "North Coffee",
  franchisee_id: "10",
  organization_active: true,
  franchisee_active: true,
  ...extra,
});
const profile = (extra: Partial<StaffProfile> = {}): StaffProfile => ({
  id: "staff-1",
  user_id: "1",
  profile_kind: "corporate_viewer",
  brand_mode: "selected",
  is_active: true,
  revision: "1",
  brands: ["rusty_taco"],
  grants: [
    { moduleId: "daily-sales", action: "read" },
    { moduleId: "daily-sales", action: "export" },
    { moduleId: "weekly-sales", action: "read" },
  ],
  ...extra,
});
const overview = (extra: Partial<Overview> = {}): Overview => ({
  users: [user("1")],
  memberships: [member()],
  organizations: [],
  franchisees: [],
  staffProfiles: [],
  brands: [
    { brand_key: "dunn_brothers", display_name: "Dunn Brothers" },
    { brand_key: "rusty_taco", display_name: "Rusty Taco" },
    { brand_key: "mooyah", display_name: "Mooyah" },
  ],
  modules: Object.fromEntries(
    ["daily-sales", "weekly-sales"].map((id) => [
      id,
      {
        franchiseeEligible: true,
        corporateEligible: true,
        readiness: { rusty_taco: "ready" },
        actions: ["read", "export"],
      },
    ]),
  ),
  brandModules: { revision: 1, approvals: [] },
  stores: [
    {
      id: "1",
      store_key: "01",
      brand_key: "dunn_brothers",
      display_name: "North",
      is_active: true,
      owner_franchisee_id: "10",
    },
    {
      id: "2",
      store_key: "02",
      brand_key: "rusty_taco",
      display_name: "East",
      is_active: true,
      owner_franchisee_id: "20",
    },
    {
      id: "3",
      store_key: "03",
      brand_key: "mooyah",
      display_name: "West",
      is_active: true,
      owner_franchisee_id: "20",
    },
  ],
  invitations: [],
  audit: [],
  ...extra,
});

test("withdrawn corporate modules are excluded from summaries and editable grants without expanding other access", () => {
  const grants = [
    ...profile().grants,
    { moduleId: "site-zeus", action: "read" },
    { moduleId: "site-zeus", action: "export" },
    { moduleId: "daily-reports", action: "read" },
    { moduleId: "daily-reports", action: "export" },
    { moduleId: "daily-sales", action: "settings.update" },
    { moduleId: "unknown", action: "read" },
    { moduleId: "__proto__", action: "read" },
    { moduleId: "read-only", action: "read" },
    { moduleId: "read-only", action: "export" },
  ];
  const data = overview({
    staffProfiles: [profile({ grants })],
    modules: {
      ...overview().modules,
      "daily-reports": {
        corporateEligible: false,
        franchiseeEligible: false,
        readiness: {
          rusty_taco: "ready",
          dunn_brothers: "ready",
          mooyah: "ready",
        },
        actions: ["read", "export", "send", "run", "settings.update"],
      },
      "site-zeus": {
        corporateEligible: false,
        franchiseeEligible: false,
        readiness: { rusty_taco: "ready" },
        actions: ["read", "export"],
      },
      "read-only": {
        corporateEligible: true,
        franchiseeEligible: false,
        readiness: { rusty_taco: "ready" },
        actions: ["read"],
      },
    },
  });
  assert.deepEqual(corporateGrants(grants, data.modules), [
    ...profile().grants,
    { moduleId: "read-only", action: "read" },
  ]);
  assert.match(
    personPresentation(user("1"), data).summary,
    /3 assigned reports/,
  );
  assert.equal(grants.length, 12, "Do not mutate the server's stored grants");
});

const sales = ["daily-sales", "weekly-sales", "hourly-sales"];
const salesModule = {
  corporateEligible: true,
  corporateEligibleByBrand: { mooyah: "selected" as const },
  franchiseeEligible: true,
  readiness: { mooyah: "ready", rusty_taco: "ready", dunn_brothers: "ready" },
  actions: ["read", "export"],
};
const staffModules: Overview["modules"] = {
  ...Object.fromEntries(sales.map((id) => [id, salesModule])),
  "reciprofity-recipes": {
    ...overview().modules["daily-sales"],
    readiness: { dunn_brothers: "ready" },
  },
  "daily-reports": { ...salesModule, corporateEligible: false },
};

const recipeModule = "reciprofity-recipes";
const recipeModules: Overview["modules"] = {
  ...staffModules,
  [recipeModule]: {
    ...salesModule,
    franchiseeEligible: false,
    readiness: { dunn_brothers: "ready", mooyah: "ready" },
    actions: ["read", "export", "recipes.manage", "mapping.update"],
  },
};

test("MOOYAH Recipes is an explicit choice with editing and flag permissions separate from sales", () => {
  const unassigned = staffReports(
    { ...staffDraft(recipeModules), brandKeys: ["mooyah"] },
    recipeModules,
  );
  assert.deepEqual(
    unassigned.options.map((option) => option.label),
    ["Daily Sales", "Weekly Sales", "Hourly Sales", "Recipes"],
  );
  assert.deepEqual(unassigned.selected, []);
  assert.equal(unassigned.warning, true);
  assert.match(unassigned.notice, /Selecting Recipes allows editing/);

  const grants = [{ moduleId: recipeModule, action: "read" }];
  const staff = profile({ brands: ["mooyah"], grants });
  const choices = staffReports(staffDraft(recipeModules, staff), recipeModules);
  assert.deepEqual(choices.selected, [recipeModule]);
  assert.equal(choices.warning, false);
  const data = overview({
    memberships: [],
    staffProfiles: [staff],
    modules: recipeModules,
  });
  const info = personPresentation(user("1"), data);
  assert.deepEqual(info.brandKeys, ["mooyah"]);
  assert.deepEqual(info.roles, ["Corporate viewer"]);
  for (const text of [info.summary, choices.notice]) {
    assert.match(text, /full MOOYAH recipe catalog/);
    assert.match(text, /ingredients, costs and history/);
    assert.match(
      text,
      /create, duplicate and edit recipes and resolve all recipe flags/,
    );
  }
  assert.doesNotMatch(info.summary, /assigned report|sales|platform admin/i);
  const combined = personPresentation(user("1"), {
    ...data,
    staffProfiles: [
      {
        ...staff,
        grants: [...grants, { moduleId: "daily-sales", action: "read" }],
      },
    ],
  });
  assert.match(combined.summary, /1 assigned report.*resolve all recipe flags/);
});

test("all brands, custom staff, inactive and export-only profiles never imply MOOYAH recipe editing", () => {
  const assigned = {
    brands: ["mooyah"],
    grants: [{ moduleId: recipeModule, action: "read" }],
  };
  for (const staff of [
    profile({ ...assigned, brand_mode: "all" }),
    profile({ ...assigned, profile_kind: "custom_staff" }),
    profile({ ...assigned, is_active: false }),
    profile({
      ...assigned,
      grants: [{ moduleId: recipeModule, action: "export" }],
    }),
  ]) {
    const data = overview({
      memberships: [],
      staffProfiles: [staff],
      modules: recipeModules,
    });
    const info = personPresentation(user("1"), data);
    assert.ok(!info.brandKeys.includes("mooyah"));
    assert.doesNotMatch(info.summary, /edit recipes|recipe flags/);
  }
});

test("a new MOOYAH-only staff invitation offers ready selected-brand sales with no implicit grants", () => {
  const draft = staffDraft(staffModules);
  assert.equal(staffReports(draft, staffModules).options.length, 4);
  const modules = {
    ...staffModules,
    unavailable: { ...salesModule, readiness: { mooyah: "development" } },
    blocked: { ...salesModule, corporateEligibleByBrand: { mooyah: false } },
  };
  const result = staffReports({ ...draft, brandKeys: ["mooyah"] }, modules);
  assert.deepEqual(
    result.options.map((item) => item.value),
    sales,
  );
  assert.deepEqual(result.selected, []);
  assert.equal(result.warning, true);
  assert.match(result.notice, /Daily Sales, Weekly Sales, and Hourly Sales/);
  assert.match(result.notice, /No MOOYAH reports are selected/);
});

test("switching brands keeps valid prior grants removable and describes their scope", () => {
  const grants = [
    { moduleId: "daily-sales", action: "read" },
    { moduleId: "weekly-sales", action: "export" },
    { moduleId: "reciprofity-recipes", action: "read" },
  ];
  const staff = profile({ brands: ["mooyah"], grants });
  const draft = staffDraft(staffModules, staff);
  const result = staffReports(draft, staffModules);
  assert.equal(result.warning, false);
  assert.deepEqual(
    result.selected,
    grants.map((g) => g.moduleId),
  );
  assert.deepEqual(
    result.options.map((item) => item.label),
    [
      "Daily Sales",
      "Weekly Sales (export only)",
      "Hourly Sales",
      "Recipe Viewer (unavailable for MOOYAH)",
    ],
  );
  const data = overview({
    memberships: [],
    staffProfiles: [staff],
    modules: staffModules,
  });
  assert.match(
    personPresentation(user("1"), data).summary,
    /1 assigned report for Mooyah/,
  );
  const mixed = { ...staff, brands: ["dunn_brothers", "mooyah"] };
  const info = personPresentation(user("1"), {
    ...data,
    staffProfiles: [mixed],
  });
  assert.deepEqual(info.brandKeys, mixed.brands);
  assert.match(
    info.summary,
    /2 assigned reports.*MOOYAH includes Daily Sales\./,
  );
  assert.deepEqual(draft.moduleGrants, grants);
});

test("all brands, Custom Staff and export-only grants do not show MOOYAH reporting access", () => {
  for (const staff of [
    profile({ brand_mode: "all", brands: [] }),
    profile({ profile_kind: "custom_staff", brands: ["mooyah"] }),
    profile({
      brands: ["mooyah"],
      grants: [{ moduleId: "daily-sales", action: "export" }],
    }),
  ]) {
    const data = overview({
      memberships: [],
      staffProfiles: [staff],
      modules: staffModules,
    });
    const result = personPresentation(user("1"), data);
    const choices = staffReports(staffDraft(staffModules, staff), staffModules);
    if (staff.brand_mode === "all") {
      assert.deepEqual(result.brandKeys, ["dunn_brothers", "rusty_taco"]);
      assert.match(result.summary, /except MOOYAH/);
      assert.equal(choices.options.length, 4);
    } else {
      assert.deepEqual(result.brandKeys, []);
      assert.match(result.summary, /No MOOYAH reports/);
      assert.equal(choices.warning, true);
    }
    assert.ok(
      personPresentation(
        user("1", { platform_admin: true }),
        data,
      ).brandKeys.includes("mooyah"),
    );
  }
});

test("mixed staff, DBAC and franchisee roles remain separate and count read reports once", () => {
  const person = user("1", { dbac_access: "read", dbac_revision: "2" });
  const data = overview({
    users: [person],
    staffProfiles: [profile()],
    memberships: [
      member({
        role: "owner",
        store_mode: "all_eligible",
        module_mode: "all_approved",
        selected_store_ids: [],
        selected_module_ids: [],
      }),
      member({
        id: "membership-b",
        organization_id: "organization-b",
        organization_name: "East Tacos",
        franchisee_id: "20",
        selected_store_ids: [2],
      }),
      member({
        id: "other-person",
        user_id: "2",
        organization_name: "Someone else's franchisee",
      }),
    ],
  });
  const result = personPresentation(person, data);
  assert.deepEqual(result.roles, [
    "Corporate viewer",
    "DBAC viewer",
    "Owner",
    "Viewer",
  ]);
  assert.equal(result.memberships.length, 2);
  assert.equal(membershipsFor(data, "1").length, 2);
  assert.deepEqual(
    new Set(result.brandKeys),
    new Set(["rusty_taco", "dunn_brothers"]),
  );
  assert.deepEqual(result.franchiseeNames, ["North Coffee", "East Tacos"]);
  assert.match(result.summary, /2 assigned reports for Rusty Taco/);
  assert.match(result.summary, /North Coffee \(owner\).*East Tacos \(viewer\)/);
  assert.match(result.summary, /Can view DBAC sales\./);
  assert.doesNotMatch(
    result.summary,
    /manage all|all current and future brands|Someone else's/,
  );
});

test("search and filters find mixed people without collapsing their distinct access", () => {
  const mixed = user("1", { dbac_access: "read" });
  const viewer = user("2");
  const dbacOnly = user("3", { dbac_access: "manage" });
  const inactiveStaff = user("4");
  const disabled = user("5", { is_active: false });
  const data = overview({
    users: [mixed, viewer, dbacOnly, inactiveStaff, disabled],
    staffProfiles: [
      profile(),
      profile({ id: "staff-4", user_id: "4", is_active: false }),
    ],
    memberships: [
      member(),
      member({
        id: "member-2",
        user_id: "2",
        organization_name: "East Coffee",
      }),
    ],
  });
  const ids = (filter: Parameters<typeof filterPeople>[1], query = "") =>
    filterPeople(data, filter, query).map((person) => person.id);
  assert.deepEqual(ids("all"), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(ids("staff"), ["1", "3", "4"]);
  assert.deepEqual(ids("franchisees"), ["1", "2"]);
  assert.deepEqual(ids("disabled"), ["5"]);
  assert.deepEqual(ids("invited"), []);
  assert.deepEqual(ids("all", "  PERSON2@EXAMPLE.INVALID  "), ["2"]);
  assert.deepEqual(ids("all", "east coffee"), ["2"]);
  assert.deepEqual(ids("all", "dbac manager"), ["3"]);
  assert.deepEqual(ids("all", "rusty taco"), ["1"]);
  assert.deepEqual(personPresentation(dbacOnly, data).brandKeys, []);
  assert.equal(
    personPresentation(dbacOnly, data).summary,
    "Can manage DBAC sales.",
  );
  assert.equal(
    personPresentation(inactiveStaff, data).summary,
    "No active staff or franchisee access is assigned.",
  );
});

test("disabled and legacy accounts never describe their stored grants as current access", () => {
  for (const person of [
    user("1", {
      is_active: false,
      platform_admin: true,
      dbac_access: "manage",
    }),
    user("1", {
      authorization_version: 1,
      platform_admin: true,
      dbac_access: "manage",
    }),
  ]) {
    const data = overview({
      users: [person],
      staffProfiles: [profile({ brand_mode: "all", brands: [] })],
      memberships: [member({ account_active: person.is_active })],
    });
    const result = personPresentation(person, data);
    assert.deepEqual(result.brandKeys, []);
    assert.doesNotMatch(
      result.summary,
      /Can view|Can manage|Has franchisee access/,
    );
    assert.match(
      result.summary,
      person.is_active
        ? /reviewed access setup/
        : /disabled.*all access are blocked/,
    );
  }
});

test("suspended, revoked, disabled and unlinked memberships cannot add effective roles or brands", () => {
  for (const membership of [
    member({ status: "suspended" }),
    member({ status: "revoked" }),
    member({ account_active: false }),
    member({ organization_active: false }),
    member({ franchisee_active: false }),
    member({ franchisee_id: null, franchisee_active: null }),
  ]) {
    assert.equal(memberIsEffective(membership), false);
    const result = personPresentation(
      user("1"),
      overview({ memberships: [membership] }),
    );
    assert.deepEqual(result.roles, []);
    assert.deepEqual(result.brandKeys, []);
    assert.equal(
      result.summary,
      "No active staff or franchisee access is assigned.",
    );
    assert.equal(
      result.memberships.length,
      1,
      "Keep the assignment visible for administrators to inspect",
    );
  }
});

test("brand summaries require the selected store to belong to that franchisee", () => {
  const result = personPresentation(
    user("1"),
    overview({ memberships: [member({ selected_store_ids: [2, 3] })] }),
  );
  assert.deepEqual(result.brandKeys, []);
  const orphaned = overview({
    memberships: [
      member({
        franchisee_id: null,
        franchisee_active: null,
        store_mode: "all_eligible",
      }),
    ],
    stores: [
      {
        id: "9",
        store_key: "09",
        brand_key: "mooyah",
        display_name: "Unassigned",
        is_active: true,
        owner_franchisee_id: null,
      },
    ],
  });
  assert.deepEqual(personPresentation(user("1"), orphaned).brandKeys, []);
});

test("historical brand visibility requires a verified period for the matching membership", () => {
  const data = overview({
    memberships: [
      member({ store_mode: "all_eligible", selected_store_ids: [] }),
    ],
    stores: [
      {
        id: "8",
        store_key: "08",
        brand_key: "rusty_taco",
        display_name: "Sold store",
        is_active: true,
        owner_franchisee_id: "20",
        ownership_periods: [
          {
            organization_id: "organization-a",
            start_business_date: "2025-01-01",
            end_business_date: "2026-01-01",
            is_current: false,
          },
        ],
      },
      {
        id: "9",
        store_key: "09",
        brand_key: "mooyah",
        display_name: "Unknown history",
        is_active: true,
        owner_franchisee_id: "20",
        ownership_periods: [
          {
            organization_id: "organization-a",
            start_business_date: null,
            end_business_date: "2026-01-01",
            is_current: false,
          },
        ],
      },
      {
        id: "10",
        store_key: "10",
        brand_key: "dunn_brothers",
        display_name: "Other owner's history",
        is_active: true,
        owner_franchisee_id: "20",
        ownership_periods: [
          {
            organization_id: "organization-other",
            start_business_date: "2025-01-01",
            end_business_date: "2026-01-01",
            is_current: false,
          },
        ],
      },
    ],
  });
  assert.deepEqual(personPresentation(user("1"), data).brandKeys, [
    "rusty_taco",
  ]);
});

test("membership cards state disabled access instead of presenting stored scopes as effective", () => {
  assert.equal(
    membershipScope(member({ account_active: false })),
    "Account disabled",
  );
  assert.equal(
    membershipScope(member({ status: "suspended" })),
    "Membership suspended",
  );
  assert.equal(
    membershipScope(member({ status: "revoked" })),
    "Membership removed",
  );
  assert.equal(
    membershipScope(member({ organization_active: false })),
    "Franchisee access suspended",
  );
  assert.equal(
    membershipScope(member({ franchisee_active: false })),
    "Franchisee access suspended",
  );
  assert.equal(membershipScope(member()), "1 selected stores · Daily Sales");
});
