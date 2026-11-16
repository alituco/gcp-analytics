import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageMember,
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
      line.includes("future eligible business stores"),
    ),
  );
});
test("role changes to admin preserve the agreed business-wide reporting policy", () => {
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
