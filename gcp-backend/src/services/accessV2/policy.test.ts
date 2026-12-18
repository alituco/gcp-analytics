import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCESS_MANIFEST,
  CORPORATE_MODULE_IDS,
  FRANCHISEE_MODULE_IDS,
} from "./manifest";
import {
  authorizeDbacOperation,
  authorizeMembershipRoleChange,
  authorizeModuleOperation,
  parseContextSelection,
  resolveAccessContext,
  resolveAuthorizationMode,
} from "./policy";
import {
  ORGANIZATION_A,
  ORGANIZATION_B,
  organizationContext,
  snapshot,
} from "./types.fixtures";
import type { AccessSnapshot, ContextSelection, MembershipRole } from "./types";

const daily = {
  moduleId: "daily-sales",
  action: "read",
  brandKey: "rusty_taco",
};
function context(selection: ContextSelection, source = snapshot()) {
  const result = resolveAccessContext(source, selection);
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

test("global inactivity and blocked state defeat every context, including platform and existing grants", () => {
  for (const selection of [
    { kind: "platform" },
    { kind: "staff" },
    { kind: "dbac" },
    { kind: "organization", id: ORGANIZATION_A },
  ] as const) {
    assert.deepEqual(
      resolveAccessContext(
        snapshot({ account: { ...snapshot().account, isActive: false } }),
        selection,
      ),
      { ok: false, reason: "inactive_account" },
    );
    assert.deepEqual(
      resolveAccessContext(
        snapshot({
          account: { ...snapshot().account, rolloutState: "blocked" },
        }),
        selection,
      ),
      { ok: false, reason: "blocked_account" },
    );
  }
});

test("account-wide v2 sentinel cannot fall back after missing/downgraded rollout state", () => {
  for (const rolloutState of [null, "legacy"] as const)
    assert.deepEqual(
      resolveAuthorizationMode({ ...snapshot().account, rolloutState }),
      { ok: false, reason: "invalid_snapshot" },
    );
  assert.deepEqual(
    resolveAuthorizationMode({
      ...snapshot().account,
      authorizationVersion: 1,
    }),
    { ok: false, reason: "invalid_snapshot" },
  );
  for (const rolloutState of [null, "legacy"] as const)
    assert.deepEqual(
      resolveAuthorizationMode({
        ...snapshot().account,
        authorizationVersion: 1,
        rolloutState,
      }),
      { ok: true, value: "legacy" },
    );
  assert.deepEqual(
    resolveAccessContext(
      snapshot({
        account: {
          ...snapshot().account,
          authorizationVersion: 1,
          rolloutState: null,
        },
      }),
      { kind: "platform" },
    ),
    { ok: false, reason: "legacy_account" },
  );
});

test("context header is explicit, singular and validated; missing selection never means platform", () => {
  assert.deepEqual(
    parseContextSelection(`organization:${ORGANIZATION_A.toUpperCase()}`),
    { ok: true, value: { kind: "organization", id: ORGANIZATION_A } },
  );
  assert.deepEqual(parseContextSelection(undefined), {
    ok: true,
    value: { kind: "account" },
  });
  assert.deepEqual(parseContextSelection("account"), {
    ok: true,
    value: { kind: "account" },
  });
  for (const value of [null, ""])
    assert.equal(parseContextSelection(value).ok, false);
  for (const value of [
    ["platform"],
    "staff,platform",
    "organization:1",
    "organization:../platform",
    "admin",
    1,
  ])
    assert.equal(parseContextSelection(value).ok, false);
  assert.deepEqual(resolveAccessContext(snapshot(), undefined), {
    ok: false,
    reason: "context_required",
  });
});

test("selected organization does not inherit platform, corporate or another membership's owner rights", () => {
  const viewer = context({ kind: "organization", id: ORGANIZATION_A });
  assert.ok(authorizeModuleOperation(viewer, daily).ok);
  assert.equal(
    authorizeModuleOperation(viewer, { ...daily, moduleId: "weekly-sales" }).ok,
    false,
  );
  assert.equal(
    authorizeModuleOperation(viewer, {
      ...daily,
      moduleId: "store-profiles",
      action: "tags.update",
    }).ok,
    false,
  );
  assert.equal(authorizeDbacOperation(viewer, "manage").ok, false);
  assert.equal(
    authorizeMembershipRoleChange(viewer, {
      organizationId: ORGANIZATION_B,
      currentRole: null,
      nextRole: "viewer",
    }).ok,
    false,
  );
  assert.ok(
    authorizeModuleOperation(
      context({ kind: "organization", id: ORGANIZATION_B }),
      { ...daily, moduleId: "weekly-sales" },
    ).ok,
  );
});

test("suspended/revoked memberships and disabled businesses cannot be selected", () => {
  for (const status of ["suspended", "revoked"] as const) {
    const source = snapshot();
    const changed = snapshot({
      memberships: source.memberships.map((m) => ({ ...m, status })),
    });
    assert.equal(
      resolveAccessContext(changed, {
        kind: "organization",
        id: ORGANIZATION_A,
      }).ok,
      false,
    );
    assert.ok(resolveAccessContext(changed, { kind: "staff" }).ok);
  }
  assert.equal(
    resolveAccessContext(
      snapshot({
        organizations: snapshot().organizations.map((o) => ({
          ...o,
          isActive: false,
        })),
      }),
      { kind: "organization", id: ORGANIZATION_A },
    ).ok,
    false,
  );
  assert.equal(
    resolveAccessContext(
      snapshot({
        memberships: snapshot().memberships.map((m) => ({ ...m, userId: 2 })),
      }),
      { kind: "organization", id: ORGANIZATION_A },
    ).ok,
    false,
  );
});

test("ambiguous and contradictory authorization rows fail closed", () => {
  const source = snapshot();
  for (const change of [
    { memberships: [...source.memberships, source.memberships[0]] },
    { organizations: [...source.organizations, source.organizations[0]] },
    {
      brandModuleApprovals: [
        ...source.brandModuleApprovals,
        source.brandModuleApprovals[0],
      ],
    },
    {
      memberships: source.memberships.map((m) => ({
        ...m,
        role: "owner" as const,
      })),
    },
  ]) {
    assert.deepEqual(
      resolveAccessContext(snapshot(change), {
        kind: "organization",
        id: ORGANIZATION_A,
      }),
      { ok: false, reason: "invalid_snapshot" },
    );
  }
  assert.deepEqual(
    resolveAccessContext(
      snapshot({
        staffProfiles: [...source.staffProfiles, source.staffProfiles[0]],
      }),
      { kind: "staff" },
    ),
    { ok: false, reason: "invalid_snapshot" },
  );
});

test("only four franchisee modules are eligible, even when rows approve a corporate/admin module", () => {
  assert.deepEqual([...FRANCHISEE_MODULE_IDS].sort(), [
    "daily-sales",
    "dunn-hot-cold-analysis",
    "hourly-sales",
    "weekly-sales",
  ]);
  const owner = organizationContext("owner", {
    brandModuleApprovals: [
      ...snapshot().brandModuleApprovals,
      {
        moduleId: "data-validation",
        brandKey: "rusty_taco",
        enabled: true,
        revision: 1,
      },
    ],
  });
  assert.equal(
    authorizeModuleOperation(owner, { ...daily, moduleId: "data-validation" })
      .ok,
    false,
  );
  assert.equal(
    authorizeModuleOperation(owner, { ...daily, moduleId: "franchisee" }).ok,
    false,
  );
});

test("brand-wide approval and module readiness are independent ceilings", () => {
  assert.equal(
    authorizeModuleOperation(
      organizationContext("owner", { brandModuleApprovals: [] }),
      daily,
    ).ok,
    false,
  );
  assert.equal(
    authorizeModuleOperation(
      organizationContext("owner", {
        brandModuleApprovals: snapshot().brandModuleApprovals.map((a) => ({
          ...a,
          enabled: false,
        })),
      }),
      daily,
    ).ok,
    false,
  );
  assert.deepEqual(
    authorizeModuleOperation(organizationContext(), {
      ...daily,
      moduleId: "dunn-hot-cold-analysis",
    }),
    { ok: false, reason: "module_unavailable" },
  );
  const dunn = organizationContext("admin", {
    brandModuleApprovals: [
      {
        moduleId: "dunn-hot-cold-analysis",
        brandKey: "dunn_brothers",
        enabled: true,
        revision: 1,
      },
    ],
  });
  assert.ok(
    authorizeModuleOperation(dunn, {
      ...daily,
      moduleId: "dunn-hot-cold-analysis",
      brandKey: "dunn_brothers",
    }).ok,
  );
  assert.equal(
    authorizeModuleOperation(dunn, {
      ...daily,
      moduleId: "dunn-hot-cold-analysis",
      brandKey: "dunn_brothers",
      action: "refresh",
    }).ok,
    false,
  );
});

test("corporate preset remains explicit read/export; no write or unknown wildcard is accepted", () => {
  const staff = context({ kind: "staff" });
  for (const moduleId of CORPORATE_MODULE_IDS) {
    const definition = ACCESS_MANIFEST[moduleId];
    for (const action of definition.actions.filter(
      (action) => action !== "read" && action !== "export",
    ))
      assert.equal(
        authorizeModuleOperation(staff, {
          moduleId,
          action,
          brandKey: "rusty_taco",
        }).ok,
        false,
      );
  }
  for (const moduleId of [
    "data-validation",
    "plum-ingestion-settings",
    "franchisee-invoices",
    "__proto__",
    "constructor",
    "unknown",
  ])
    assert.equal(
      authorizeModuleOperation(staff, { ...daily, moduleId }).ok,
      false,
    );
  for (const action of ["*", "manage", "write", "refresh"])
    assert.equal(
      authorizeModuleOperation(staff, { ...daily, action }).ok,
      false,
    );
  const noGrants = context(
    { kind: "staff" },
    snapshot({
      staffProfiles: snapshot().staffProfiles.map((p) => ({
        ...p,
        moduleGrants: [],
      })),
    }),
  );
  assert.equal(authorizeModuleOperation(noGrants, daily).ok, false);
  assert.equal(
    authorizeModuleOperation(staff, { ...daily, brandKey: "dunn_brothers" }).ok,
    false,
  );
});

test("Export Data follows corporate sales download permissions for each supported brand", () => {
  const page = { ...daily, moduleId: "export-data" };
  for (const brandKey of ["rusty_taco", "dunn_brothers", "mooyah"]) {
    assert.equal(
      authorizeModuleOperation(context({ kind: "platform" }), {
        ...page,
        brandKey,
      }).ok,
      brandKey !== "mooyah",
    );
  }
  assert.equal(
    authorizeModuleOperation(
      context({ kind: "organization", id: ORGANIZATION_A }),
      page,
    ).ok,
    false,
  );
  for (const profileKind of ["corporate_viewer", "custom_staff"] as const) {
    for (const actions of [[], ["read"], ["export"], ["read", "export"]]) {
      const staff = context(
        { kind: "staff" },
        snapshot({
          staffProfiles: snapshot().staffProfiles.map((p) => ({
            ...p,
            profileKind,
            brandMode: "selected",
            brandKeys: ["rusty_taco"],
            moduleGrants: actions.map((action) => ({
              moduleId: "daily-sales",
              action,
            })),
          })),
        }),
      );
      assert.equal(
        authorizeModuleOperation(staff, page).ok,
        profileKind === "corporate_viewer" && actions.length === 2,
      );
      assert.equal(
        authorizeModuleOperation(staff, { ...page, brandKey: "dunn_brothers" })
          .ok,
        false,
      );
    }
  }
});

test("only corporate viewers with both Dunn Item Sales grants can build reports or edit shared item groups", () => {
  const brandKey = "dunn_brothers";
  const moduleId = "item-sales";
  const grantedActions = ["catalog.search", "groups.create", "groups.update"];
  for (const profileKind of ["corporate_viewer", "custom_staff"] as const) {
    for (const actions of [[], ["read"], ["export"], ["read", "export"]]) {
      const source = snapshot({
        platformAdmin: null,
        staffProfiles: snapshot().staffProfiles.map((profile) => ({
          ...profile,
          profileKind,
          brandMode: "selected",
          brandKeys: [brandKey],
          moduleGrants: actions.map((action) => ({ moduleId, action })),
        })),
      });
      for (const kind of ["staff", "account"] as const) {
        const actor = context({ kind }, source);
        for (const action of grantedActions) {
          assert.equal(
            authorizeModuleOperation(actor, { moduleId, brandKey, action }).ok,
            actions.length === 2 && profileKind === "corporate_viewer",
          );
          assert.equal(
            authorizeModuleOperation(actor, {
              moduleId,
              brandKey: "rusty_taco",
              action,
            }).ok,
            false,
          );
        }
        assert.equal(
          authorizeModuleOperation(actor, {
            moduleId,
            brandKey,
            action: "groups.archive",
          }).ok,
          false,
        );
      }
    }
  }
  for (const action of grantedActions) {
    assert.equal(
      authorizeModuleOperation(organizationContext(), {
        moduleId,
        brandKey,
        action,
      }).ok,
      false,
    );
    assert.equal(
      authorizeModuleOperation(context({ kind: "dbac" }), {
        moduleId,
        brandKey,
        action,
      }).ok,
      false,
    );
  }
});

test("MOOYAH recipe editing follows only explicit corporate viewer read grants and remains independent of Dunn", () => {
  const moduleId = "reciprofity-recipes";
  const source = snapshot();
  for (const profileKind of ["corporate_viewer", "custom_staff"] as const)
    for (const brandMode of ["all", "selected"] as const)
      for (const brandKeys of [
        ["dunn_brothers"],
        ["mooyah"],
        ["mooyah", "dunn_brothers"],
      ])
        for (const action of [
          "read",
          "export",
          "recipes.manage",
          "mapping.update",
        ]) {
          const staff = context(
            { kind: "staff" },
            snapshot({
              platformAdmin: null,
              staffProfiles: [
                {
                  ...source.staffProfiles[0]!,
                  profileKind,
                  brandMode,
                  brandKeys,
                  moduleGrants: [{ moduleId, action }],
                },
              ],
            }),
          );
          const allowed = (brandKey: string, verb: string) =>
            authorizeModuleOperation(staff, {
              brandKey,
              moduleId,
              action: verb,
            }).ok;
          const editable =
            profileKind === "corporate_viewer" &&
            brandMode === "selected" &&
            brandKeys.includes("mooyah") &&
            action === "read";
          assert.equal(allowed("mooyah", "read"), editable);
          assert.equal(allowed("mooyah", "recipes.manage"), editable);
          assert.equal(allowed("mooyah", "mapping.update"), false);
          assert.equal(allowed("mooyah", "tags.update"), false);
          assert.equal(allowed("dunn_brothers", "recipes.manage"), false);
          assert.equal(
            allowed("dunn_brothers", "read"),
            action === "read" &&
              (brandMode === "all" || brandKeys.includes("dunn_brothers")),
          );
        }
  for (const role of ["owner", "admin", "viewer"] as const)
    assert.equal(
      authorizeModuleOperation(organizationContext(role), {
        moduleId,
        brandKey: "mooyah",
        action: "recipes.manage",
      }).ok,
      false,
    );
});

test("Daily Reports require platform authority even with stale all-brand or brand grants", () => {
  const moduleId = "daily-reports";
  assert.equal(CORPORATE_MODULE_IDS.includes(moduleId), false);
  assert.equal(FRANCHISEE_MODULE_IDS.includes(moduleId), false);
  for (const brandKey of ["rusty_taco", "dunn_brothers", "mooyah"]) {
    for (const action of ACCESS_MANIFEST[moduleId].actions) {
      const request = { moduleId, brandKey, action };
      assert.ok(
        authorizeModuleOperation(context({ kind: "platform" }), request).ok,
      );
      assert.ok(
        authorizeModuleOperation(context({ kind: "account" }), request).ok,
      );
      assert.equal(
        authorizeModuleOperation(organizationContext("owner"), request).ok,
        false,
      );
      for (const profileKind of ["corporate_viewer", "custom_staff"] as const) {
        const source = snapshot({
          platformAdmin: null,
          staffProfiles: snapshot().staffProfiles.map((profile) => ({
            ...profile,
            profileKind,
            brandMode: profileKind === "corporate_viewer" ? "all" : "selected",
            brandKeys: [brandKey],
            moduleGrants: [
              { moduleId, action: "read" },
              { moduleId, action: "export" },
            ],
          })),
        });
        for (const kind of ["staff", "account"] as const)
          assert.equal(
            authorizeModuleOperation(context({ kind }, source), request).ok,
            false,
          );
      }
    }
  }
});

test("SiteZeus denies corporate and custom staff even with older explicit grants", () => {
  assert.equal(CORPORATE_MODULE_IDS.includes("site-zeus"), false);
  for (const profileKind of ["corporate_viewer", "custom_staff"] as const) {
    const source = snapshot({
      platformAdmin: null,
      staffProfiles: snapshot().staffProfiles.map((profile) => ({
        ...profile,
        profileKind,
        brandMode: "all",
        moduleGrants: [
          { moduleId: "site-zeus", action: "read" },
          { moduleId: "site-zeus", action: "export" },
        ],
      })),
    });
    for (const kind of ["staff", "account"] as const)
      for (const action of ["read", "export"])
        assert.deepEqual(
          authorizeModuleOperation(context({ kind }, source), {
            ...daily,
            moduleId: "site-zeus",
            action,
          }),
          { ok: false, reason: "module_forbidden" },
        );
  }
});

test("unpublished modules stay unavailable even to a platform context", () => {
  const platform = context({ kind: "platform" });
  for (const moduleId of ["ai-copilot", "franchisee", "leaderboard"])
    assert.deepEqual(
      authorizeModuleOperation(platform, { ...daily, moduleId }),
      { ok: false, reason: "module_unavailable" },
    );
  assert.equal(
    authorizeModuleOperation(platform, { ...daily, moduleId: "site-zeus" }).ok,
    true,
  );
  assert.equal(
    authorizeModuleOperation(platform, {
      ...daily,
      moduleId: "site-zeus",
      brandKey: "dunn_brothers",
    }).ok,
    false,
  );
  assert.ok(
    authorizeModuleOperation(platform, {
      ...daily,
      moduleId: "store-profiles",
      action: "tags.update",
    }).ok,
  );
  assert.equal(
    authorizeModuleOperation(platform, {
      ...daily,
      moduleId: "store-profiles",
      action: "send",
    }).ok,
    false,
  );
});

test("DBAC requires its explicit product context; read and manage stay independent of restaurant membership", () => {
  for (const dbacGrant of ["read", "manage"] as const) {
    const dbac = context(
      { kind: "dbac" },
      snapshot({
        organizations: [],
        memberships: [],
        staffProfiles: [],
        platformAdmin: null,
        dbacGrant,
      }),
    );
    assert.ok(authorizeDbacOperation(dbac, "read").ok);
    assert.equal(
      authorizeDbacOperation(dbac, "manage").ok,
      dbacGrant === "manage",
    );
    assert.ok(
      authorizeModuleOperation(dbac, { moduleId: "dbac-sales", action: "read" })
        .ok,
    );
    assert.equal(authorizeModuleOperation(dbac, daily).ok, false);
  }
  assert.equal(
    resolveAccessContext(snapshot({ dbacGrant: null }), { kind: "dbac" }).ok,
    false,
  );
  assert.equal(
    authorizeDbacOperation(context({ kind: "staff" }), "manage").ok,
    false,
  );
  assert.ok(authorizeDbacOperation(context({ kind: "platform" }), "manage").ok);
});

test("owner/admin delegation matrix cannot promote owners, affect another business or modify self", () => {
  for (const actor of ["owner", "admin", "viewer"] as const) {
    const resolved = organizationContext(actor);
    for (const currentRole of [null, "owner", "admin", "viewer"] as const)
      for (const nextRole of [null, "owner", "admin", "viewer"] as const) {
        const permitted: readonly (MembershipRole | null)[] =
          actor === "owner"
            ? [null, "admin", "viewer"]
            : actor === "admin"
              ? [null, "viewer"]
              : [];
        const expected =
          permitted.includes(currentRole) &&
          permitted.includes(nextRole) &&
          (currentRole !== null || nextRole !== null);
        assert.equal(
          authorizeMembershipRoleChange(resolved, {
            organizationId: ORGANIZATION_A,
            targetUserId: 2,
            currentRole,
            nextRole,
          }).ok,
          expected,
          `${actor}: ${currentRole} -> ${nextRole}`,
        );
      }
    assert.equal(
      authorizeMembershipRoleChange(resolved, {
        organizationId: ORGANIZATION_B,
        currentRole: null,
        nextRole: "viewer",
      }).ok,
      false,
    );
    assert.equal(
      authorizeMembershipRoleChange(resolved, {
        organizationId: ORGANIZATION_A,
        targetUserId: 1,
        currentRole: "viewer",
        nextRole: "viewer",
      }).ok,
      false,
    );
  }
  assert.ok(
    authorizeMembershipRoleChange(context({ kind: "platform" }), {
      organizationId: ORGANIZATION_A,
      currentRole: null,
      nextRole: "owner",
    }).ok,
  );
});

test("custom staff can combine restricted Dunn reporting with independent DBAC management", () => {
  const source: AccessSnapshot = snapshot({
    staffProfiles: snapshot().staffProfiles.map((p) => ({
      ...p,
      profileKind: "custom_staff",
      brandKeys: ["dunn_brothers"],
      moduleGrants: [{ moduleId: "dunn-hot-cold-analysis", action: "read" }],
    })),
  });
  const staff = context({ kind: "staff" }, source);
  assert.ok(
    authorizeModuleOperation(staff, {
      moduleId: "dunn-hot-cold-analysis",
      action: "read",
      brandKey: "dunn_brothers",
    }).ok,
  );
  assert.equal(
    authorizeModuleOperation(staff, {
      moduleId: "dunn-hot-cold-analysis",
      action: "refresh",
      brandKey: "dunn_brothers",
    }).ok,
    false,
  );
  assert.equal(
    authorizeModuleOperation(staff, { ...daily, brandKey: "dunn_brothers" }).ok,
    false,
  );
  assert.ok(
    authorizeDbacOperation(context({ kind: "dbac" }, source), "manage").ok,
  );
});
