import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageMember,
  showFranchiseeInAccess,
  franchiseeStatus,
  type Franchisee,
  invitationFragmentUrl,
  membershipBody,
  scopeSummary,
  type MembershipDraft,
} from "./model";

const draft: MembershipDraft = {
  role: "viewer",
  status: "active",
  storeMode: "selected",
  moduleMode: "selected",
  selectedStoreIds: [],
  selectedModuleIds: [],
};
test("empty explicit scopes remain empty and preview states their denial", () => {
  assert.deepEqual(membershipBody(draft).selectedStoreIds, []);
  assert.ok(scopeSummary(draft, []).includes("No store access"));
  assert.ok(scopeSummary(draft, []).includes("No module access"));
});
test("all-current/future modes remove stale selections and explain their scope", () => {
  const all: MembershipDraft = {
    ...draft,
    storeMode: "all_eligible",
    moduleMode: "all_approved",
    selectedStoreIds: [9],
    selectedModuleIds: ["daily-sales"],
  };
  assert.deepEqual(membershipBody(all).selectedStoreIds, []);
  assert.deepEqual(membershipBody(all).selectedModuleIds, []);
  assert.ok(
    scopeSummary(all, []).some((line) =>
      line.includes("future stores for this franchisee"),
    ),
  );
});
test("role changes to admin preserve the agreed franchisee-wide reporting policy", () => {
  assert.deepEqual(membershipBody({ ...draft, role: "admin" }), {
    role: "admin",
    status: "active",
    storeMode: "all_eligible",
    moduleMode: "all_approved",
    selectedStoreIds: [],
    selectedModuleIds: [],
  });
  assert.equal(canManageMember("admin", "admin"), false);
  assert.equal(canManageMember("admin", "owner"), false);
  assert.equal(canManageMember("admin", "viewer"), true);
  assert.equal(canManageMember("owner", "owner"), false);
  assert.equal(canManageMember("platform", "owner"), true);
});
test("manual invitation URL carries the token only in the fragment", () => {
  const url = new URL(
    invitationFragmentUrl(
      "https://dashboard.example/app/access",
      "a".repeat(43),
    ),
  );
  assert.equal(url.pathname, "/invite");
  assert.equal(url.search, "");
  assert.equal(url.hash, `#token=${"a".repeat(43)}`);
  assert.throws(() =>
    invitationFragmentUrl("https://dashboard.example", "bad?token=value"),
  );
});

test("franchisee picker uses ownership evidence or reviewed profile, never names", () => {
  const source: Franchisee = {
    id: 1,
    name: "GCP",
    isActive: true,
    organizationId: null,
    grantable: false,
    unavailableReason: "no_ownership_evidence",
    currentStoreCount: 0,
    historicalStoreCount: 0,
  };
  assert.equal(showFranchiseeInAccess(source), false);
  assert.equal(
    showFranchiseeInAccess({ ...source, name: "A franchisee-like name" }),
    false,
  );
  assert.equal(
    showFranchiseeInAccess({
      ...source,
      currentStoreCount: 1,
      grantable: true,
    }),
    true,
  );
  assert.equal(
    showFranchiseeInAccess({
      ...source,
      organizationId: "existing-reviewed-profile",
    }),
    true,
  );
  assert.equal(
    showFranchiseeInAccess({ ...source, historicalStoreCount: 1 }),
    true,
  );
  assert.equal(
    franchiseeStatus({ ...source, isActive: false }),
    "Inactive franchisee",
  );
  assert.equal(
    franchiseeStatus({
      ...source,
      organizationId: "existing-reviewed-profile",
      unavailableReason: "access_suspended",
    }),
    "Access suspended",
  );
});
