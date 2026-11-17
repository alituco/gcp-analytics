import assert from "node:assert/strict";
import test from "node:test";
import {
  assignableTeamRoles,
  canEditTeamMember,
  invitationScopeText,
  memberDraft,
  teamScopeIsValid,
  teamScopeText,
} from "./teamViewModel";
import type { Membership, Team } from "./model";

const member: Membership = {
  id: "m1",
  user_id: "8",
  email: "viewer@example.com",
  role: "viewer",
  status: "active",
  account_active: true,
  store_mode: "selected",
  module_mode: "selected",
  selected_store_ids: [1, 2],
  selected_module_ids: ["daily-sales", "weekly-sales"],
  revision: "4",
};
const team: Team = {
  organization: { id: "team", name: "Team", is_active: true, revision: "2" },
  members: [member],
  invitations: [],
  stores: [
    {
      id: "1",
      store_key: "001",
      brand_key: "dunn_brothers",
      display_name: "First store",
      is_active: true,
    },
  ],
  modules: [
    {
      brand_key: "dunn_brothers",
      module_id: "daily-sales",
      enabled: true,
      revision: "1",
    },
    {
      brand_key: "dunn_brothers",
      module_id: "weekly-sales",
      enabled: false,
      revision: "1",
    },
  ],
};

test("team editing respects hierarchy and protects the manager's own membership", () => {
  assert.deepEqual(assignableTeamRoles("platform"), [
    "owner",
    "admin",
    "viewer",
  ]);
  assert.deepEqual(assignableTeamRoles("owner"), ["admin", "viewer"]);
  assert.deepEqual(assignableTeamRoles("admin"), ["viewer"]);
  assert.deepEqual(assignableTeamRoles("viewer"), []);
  assert.equal(canEditTeamMember("admin", member, "7"), true);
  assert.equal(canEditTeamMember("admin", member, "8"), false);
  assert.equal(
    canEditTeamMember("admin", { ...member, role: "admin" }, "7"),
    false,
  );
  assert.equal(
    canEditTeamMember("owner", { ...member, role: "owner" }, "7"),
    false,
  );
  assert.equal(
    canEditTeamMember("platform", { ...member, role: "owner" }, "8"),
    true,
  );
});

test("editing cannot retain out-of-franchisee stores or disabled report selections", () => {
  const draft = memberDraft(member, team);
  assert.deepEqual(draft.selectedStoreIds, [1]);
  assert.deepEqual(draft.selectedModuleIds, ["daily-sales"]);
  assert.equal(draft.storeMode, "selected");
  assert.equal(draft.moduleMode, "selected");
  assert.equal(teamScopeText(member, team)[1], "Daily Sales");
});

test("new selected-scope viewers need both a store and report without widening to all", () => {
  const draft = memberDraft(member, team);
  assert.equal(teamScopeIsValid(draft), true);
  assert.equal(teamScopeIsValid({ ...draft, selectedStoreIds: [] }), false);
  assert.equal(teamScopeIsValid({ ...draft, selectedModuleIds: [] }), false);
  assert.equal(
    teamScopeIsValid({
      ...draft,
      selectedStoreIds: [],
      selectedModuleIds: [],
      storeMode: "all_eligible",
      moduleMode: "all_approved",
    }),
    true,
  );
});

test("pending invitation scope comes from its assigned fields and current report ceiling", () => {
  const invitation = {
    id: "i1",
    email: "new@example.com",
    target_role: "viewer" as const,
    status: "pending",
    expires_at: "2026-12-01",
    revision: "1",
  };
  assert.deepEqual(invitationScopeText(invitation, team), [
    "Assigned on acceptance",
    "",
  ]);
  assert.deepEqual(
    invitationScopeText(
      {
        ...invitation,
        store_mode: "selected",
        module_mode: "selected",
        selected_store_ids: [1],
        selected_module_ids: ["daily-sales", "weekly-sales"],
      },
      team,
    ),
    ["First store", "Daily Sales"],
  );
});

test("inactive accounts, memberships, and franchisees never claim current report access", () => {
  for (const role of ["viewer", "admin", "owner"] as const) {
    assert.deepEqual(
      teamScopeText({ ...member, role, account_active: false }, team),
      ["No current access", "Account disabled"],
    );
    assert.deepEqual(
      teamScopeText({ ...member, role, status: "revoked" }, team),
      ["No current access", "Removed from this team"],
    );
    assert.deepEqual(
      teamScopeText({ ...member, role, status: "suspended" }, team),
      ["No current access", "Membership suspended"],
    );
    assert.deepEqual(
      teamScopeText(
        { ...member, role },
        { ...team, organization: { ...team.organization, is_active: false } },
      ),
      ["No current access", "Franchisee access suspended"],
    );
  }
  assert.equal(teamScopeText(member, team)[1], "Daily Sales");
  assert.equal(
    memberDraft({ ...member, status: "suspended" }, team).selectedModuleIds[0],
    "daily-sales",
  );
});
