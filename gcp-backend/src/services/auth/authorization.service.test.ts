import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { pool } from "../../config/db";
import type { DbUser } from "../../repositories/users.repo";

type AuthorizationService = typeof import("./authorization.service");

type AuthScenario = {
  user: DbUser;
  accessibleBrands: string[];
  dbacAccess?: "read" | "manage";
  dbacLookupError?: Error;
  assignedPlatformAdmin?: boolean;
};

const priorRequireV2 = process.env.ACCESS_REQUIRE_V2;
process.env.ACCESS_REQUIRE_V2 = "false"; // Explicit legacy-policy compatibility coverage.

const priorAdminRoles = process.env.AUTH_ADMIN_ROLES;
const priorPreviewEmails = process.env.AUTH_FEATURE_PREVIEW_EMAILS;

// The authorization service snapshots these settings at module load, so make
// the test independent of a developer's local environment before importing it.
process.env.AUTH_ADMIN_ROLES = "admin";
process.env.AUTH_FEATURE_PREVIEW_EMAILS = "preview@example.com";

let buildRequestAuthContext: AuthorizationService["buildRequestAuthContext"];

test.before(async () => {
  ({ buildRequestAuthContext } = await import("./authorization.service"));
});

test.after(() => {
  if (priorRequireV2 === undefined) delete process.env.ACCESS_REQUIRE_V2;
  else process.env.ACCESS_REQUIRE_V2 = priorRequireV2;
  if (priorAdminRoles === undefined) delete process.env.AUTH_ADMIN_ROLES;
  else process.env.AUTH_ADMIN_ROLES = priorAdminRoles;

  if (priorPreviewEmails === undefined)
    delete process.env.AUTH_FEATURE_PREVIEW_EMAILS;
  else process.env.AUTH_FEATURE_PREVIEW_EMAILS = priorPreviewEmails;
});

function dbUser(overrides: Partial<DbUser>): DbUser {
  return {
    id: 100,
    email: "user@example.com",
    password_hash: "not-used-by-authorization-tests",
    role: "viewer",
    franchisee_id: 200,
    is_active: true,
    authorization_version: 1,
    ...overrides,
  };
}

function mockAuthorizationQueries(t: TestContext, scenario: AuthScenario) {
  const queries = { dbac: 0, brands: 0, stores: 0, platformAdmin: 0 };
  t.mock.method(pool, "query", async (query: unknown, values?: unknown[]) => {
    const sql =
      typeof query === "string"
        ? query
        : String((query as { text?: unknown })?.text ?? "");

    if (sql.includes(" AS brand_module_settings")) {
      return { rows: [{ account: scenario.user }] };
    }

    if (/FROM public\.platform_admin_assignments/i.test(sql)) {
      queries.platformAdmin++;
      return {
        rows: scenario.assignedPlatformAdmin ? [{ assigned: true }] : [],
      };
    }

    if (/FROM public\.dbac_access_grants/i.test(sql)) {
      queries.dbac++;
      if (scenario.dbacLookupError) throw scenario.dbacLookupError;
      return {
        rows: scenario.dbacAccess
          ? [{ access_level: scenario.dbacAccess }]
          : [],
      };
    }

    if (/\bFROM\s+users\b/i.test(sql)) {
      return { rows: [scenario.user] };
    }

    if (/ORDER\s+BY\s+brand_key/i.test(sql)) {
      queries.brands++;
      return {
        rows: scenario.accessibleBrands.map((brandKey) => ({
          brand_key: brandKey,
        })),
      };
    }

    if (/\)\s+base\s+LEFT\s+JOIN\s+public\.store_site_profile/i.test(sql)) {
      queries.stores++;
      const brandKey = String(values?.[1] ?? "");
      assert.ok(
        scenario.accessibleBrands.includes(brandKey),
        `unexpected store lookup for brand ${brandKey}`,
      );
      return {
        rows: [
          {
            id: 300,
            store_key: "001",
            brand_key: brandKey,
            display_name: "Authorization Test Store",
            owner_franchisee_id: scenario.user.franchisee_id,
            franchisee_name: "Authorization Test Franchisee",
            is_active: true,
            comp: false,
            tags: [],
          },
        ],
      };
    }

    throw new Error(`unexpected authorization query: ${sql}`);
  });
  return queries;
}

test("V2 is required by default and unknown legacy accounts never reach legacy grant queries", async (t) => {
  const lookups = mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin" }),
    accessibleBrands: ["rusty_taco"],
    dbacAccess: "manage",
  });
  try {
    for (const value of [undefined, "true", "FALSE", "0", ""]) {
      if (value === undefined) delete process.env.ACCESS_REQUIRE_V2;
      else process.env.ACCESS_REQUIRE_V2 = value;
      await assert.rejects(buildRequestAuthContext(100), {
        code: "ACCESS_MIGRATION_REQUIRED",
        status: 403,
      });
    }
    assert.deepEqual(lookups, {
      dbac: 0,
      brands: 0,
      stores: 0,
      platformAdmin: 0,
    });
    process.env.ACCESS_REQUIRE_V2 = "false";
    assert.equal((await buildRequestAuthContext(100))?.role, "admin");
  } finally {
    process.env.ACCESS_REQUIRE_V2 = "false";
  }
});

test("missing authorization sentinel cannot fall back to legacy administrator access", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin", authorization_version: undefined }),
    accessibleBrands: ["rusty_taco"],
  });
  await assert.rejects(buildRequestAuthContext(100), {
    code: "INVALID_AUTHORIZATION_VERSION",
    status: 503,
  });
});

test("admin without Dunn brand access cannot export or manage LTO campaigns", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin" }),
    accessibleBrands: ["rusty_taco"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("dunn.lto.export"), false);
  assert.equal(authz.hasCapability("dunn.lto.manage"), false);
});

test("ordinary MOOYAH Plum administrators require both brand access and an admin role", async (t) => {
  for (const [role, brand, expected] of [
    ["admin", "mooyah", true],
    ["viewer", "mooyah", false],
    ["admin", "rusty_taco", false],
  ] as const) {
    mockAuthorizationQueries(t, {
      user: dbUser({ role }),
      accessibleBrands: [brand],
    });
    const authz = await buildRequestAuthContext(100);
    assert.equal(authz?.hasCapability("mooyah.plum.admin"), expected);
    t.mock.restoreAll();
  }
});

test("only an assigned admin can operate MOOYAH ingestion before the brand has active stores", async (t) => {
  for (const [role, assigned, expected] of [
    ["admin", true, true],
    ["admin", false, false],
    ["viewer", true, false],
  ] as const) {
    const queries = mockAuthorizationQueries(t, {
      user: dbUser({ role }),
      accessibleBrands: [],
      assignedPlatformAdmin: assigned,
    });
    const authz = await buildRequestAuthContext(100);
    assert.ok(authz);
    assert.equal(authz.hasCapability("mooyah.plum.admin"), expected);
    assert.equal(authz.hasBrandAccess("mooyah"), false);
    assert.equal(authz.hasCapability("rusty.plum.admin"), false);
    assert.equal(authz.hasCapability("dunn.plum.admin"), false);
    assert.equal(authz.hasCapability("analytics.read"), false);
    assert.equal(queries.platformAdmin, role === "admin" ? 1 : 0);
    t.mock.restoreAll();
  }
});

test("non-admin Dunn users receive export but not campaign management", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({
      email: "dunn.viewer@example.com",
      role: "viewer",
    }),
    accessibleBrands: ["dunn_brothers"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("dunn.lto.export"), true);
  assert.equal(authz.hasCapability("dunn.lto.manage"), false);
  assert.equal(authz.hasCapability("store_profiles.tags.edit"), true);
  assert.equal(authz.hasCapability("store_profiles.edit"), false);
});

test("Dunn admin receives both existing export and campaign-management capabilities", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin" }),
    accessibleBrands: ["dunn_brothers"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasBrandAccess("dunn_brothers"), true);
  assert.equal(authz.hasCapability("dunn.lto.export"), true);
  assert.equal(authz.hasCapability("dunn.lto.manage"), true);
  assert.equal(authz.hasCapability("store_profiles.tags.edit"), true);
  assert.equal(authz.hasCapability("store_profiles.edit"), true);
  assert.equal(authz.hasCapability("features.preview"), false);
});

test("users without an accessible brand cannot edit store-profile tags", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "viewer" }),
    accessibleBrands: [],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("analytics.read"), false);
  assert.equal(authz.hasCapability("store_profiles.tags.edit"), false);
  assert.equal(authz.hasCapability("store_profiles.edit"), false);
});

test("preview capability is explicit and independent of the admin role", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ email: "Preview@Example.com", role: "viewer" }),
    accessibleBrands: ["rusty_taco"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("features.preview"), true);
  assert.equal(authz.hasCapability("rusty.plum.admin"), false);
});

test("ordinary restaurant viewers do not inherit DBAC from their brand or email", async (t) => {
  for (const email of ["preview@example.com", "administrator@example.test"]) {
    mockAuthorizationQueries(t, {
      user: dbUser({ role: "viewer", email }),
      accessibleBrands: ["dunn_brothers"],
    });
    const authz = await buildRequestAuthContext(100);
    assert.ok(authz);
    assert.equal(authz.accessProfile, "standard");
    assert.equal(authz.hasCapability("dbac.sales.read"), false);
    assert.equal(authz.hasCapability("dbac.sales.manage"), false);
  }
});

test("administrators manage DBAC without a grant lookup or restaurant membership", async (t) => {
  const queries = mockAuthorizationQueries(t, {
    user: dbUser({
      role: " ADMIN ",
      access_profile: "dbac_reporting",
      franchisee_id: null,
    }),
    accessibleBrands: [],
    dbacLookupError: new Error("DBAC grant storage unavailable"),
  });
  const authz = await buildRequestAuthContext(100);
  assert.ok(authz);
  assert.equal(authz.role, "admin");
  assert.equal(authz.accessProfile, "standard");
  assert.deepEqual(authz.capabilities, [
    "dbac.sales.manage",
    "dbac.sales.read",
  ]);
  assert.deepEqual(authz.accessibleBrands, []);
  assert.deepEqual(authz.accessibleStoreIdNumsByBrand, {});
  assert.equal(queries.dbac, 0);
});

test("explicit DBAC read restricts non-admin capabilities without changing restaurant store scope", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "viewer", access_profile: "dbac_reporting" }),
    accessibleBrands: ["dunn_brothers"],
    dbacAccess: "read",
  });
  const authz = await buildRequestAuthContext(100);
  assert.ok(authz);
  assert.equal(authz.accessProfile, "dbac_reporting");
  assert.deepEqual(authz.capabilities, ["analytics.read", "dbac.sales.read"]);
  assert.deepEqual(authz.accessibleBrands, ["dunn_brothers"]);
  assert.deepEqual(authz.accessibleStoreIdsByBrand, { dunn_brothers: [300] });
  assert.deepEqual(authz.accessibleStoreIdNumsByBrand, { dunn_brothers: [1] });
});

test("DBAC manage implies read without requiring or granting restaurant membership", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ franchisee_id: null, access_profile: "dbac_reporting" }),
    accessibleBrands: [],
    dbacAccess: "manage",
  });
  const authz = await buildRequestAuthContext(100);
  assert.ok(authz);
  assert.equal(authz.accessProfile, "dbac_reporting");
  assert.deepEqual(authz.capabilities, [
    "dbac.sales.manage",
    "dbac.sales.read",
  ]);
  assert.deepEqual(authz.accessibleBrands, []);
  assert.deepEqual(authz.accessibleStoreIdNumsByBrand, {});
});

test("administrators keep full DBAC and normal admin access despite a stored read-only grant", async (t) => {
  const queries = mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin", access_profile: "dbac_reporting" }),
    accessibleBrands: ["dunn_brothers"],
    dbacAccess: "read",
  });
  const authz = await buildRequestAuthContext(100);
  assert.ok(authz);
  assert.equal(authz.accessProfile, "standard");
  assert.equal(authz.hasCapability("dunn.plum.admin"), true);
  assert.equal(authz.hasCapability("dbac.sales.read"), true);
  assert.equal(authz.hasCapability("dbac.sales.manage"), true);
  assert.equal(queries.dbac, 0);
});

test("inactive accounts cannot use an explicit DBAC grant", async (t) => {
  for (const access_profile of ["standard", "dbac_reporting"] as const) {
    mockAuthorizationQueries(t, {
      user: dbUser({ is_active: false, access_profile }),
      accessibleBrands: ["dunn_brothers"],
      dbacAccess: "manage",
    });
    assert.equal(await buildRequestAuthContext(100), null);
  }
});

test("reporting profile persists without a Shopify grant and retains only restaurant reporting capabilities", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ access_profile: "dbac_reporting" }),
    accessibleBrands: ["dunn_brothers"],
  });
  const authz = await buildRequestAuthContext(100);
  assert.ok(authz);
  assert.equal(authz.accessProfile, "dbac_reporting");
  assert.deepEqual(authz.capabilities, ["analytics.read"]);
  assert.deepEqual(authz.accessibleStoreIdNumsByBrand, { dunn_brothers: [1] });
});

test("Shopify grants add only the requested capabilities to existing non-admin access", async (t) => {
  for (const access_profile of [undefined, "standard"] as const) {
    const scenario: AuthScenario = {
      user: dbUser({ access_profile }),
      accessibleBrands: ["dunn_brothers", "rusty_taco"],
    };
    mockAuthorizationQueries(t, scenario);
    const baseline = await buildRequestAuthContext(100);
    assert.ok(baseline);
    for (const dbacAccess of ["read", "manage"] as const) {
      mockAuthorizationQueries(t, {
        ...scenario,
        dbacAccess,
      });
      const authz = await buildRequestAuthContext(100);
      assert.ok(authz);
      assert.equal(authz.accessProfile, "standard");
      assert.equal(authz.role, "viewer");
      assert.equal(authz.hasCapability("dbac.sales.read"), true);
      assert.equal(
        authz.hasCapability("dbac.sales.manage"),
        dbacAccess === "manage",
      );
      assert.deepEqual(
        authz.capabilities.filter(
          (capability) => !capability.startsWith("dbac."),
        ),
        baseline.capabilities,
      );
      assert.deepEqual(authz.accessibleBrands, baseline.accessibleBrands);
      assert.deepEqual(
        authz.accessibleStoreIdsByBrand,
        baseline.accessibleStoreIdsByBrand,
      );
      assert.deepEqual(
        authz.accessibleStoreIdNumsByBrand,
        baseline.accessibleStoreIdNumsByBrand,
      );
      for (const capability of [
        "data_validation.admin",
        "dunn.plum.admin",
        "dunn.lto.manage",
        "rusty.plum.admin",
        "store_profiles.edit",
      ] as const) {
        assert.equal(authz.hasCapability(capability), false);
      }
    }
    mockAuthorizationQueries(t, scenario);
    const revoked = await buildRequestAuthContext(100);
    assert.ok(revoked);
    assert.equal(revoked.accessProfile, "standard");
    assert.deepEqual(revoked.capabilities, baseline.capabilities);
    assert.deepEqual(revoked.accessibleBrands, baseline.accessibleBrands);
    assert.deepEqual(
      revoked.accessibleStoreIdsByBrand,
      baseline.accessibleStoreIdsByBrand,
    );
    assert.deepEqual(
      revoked.accessibleStoreIdNumsByBrand,
      baseline.accessibleStoreIdNumsByBrand,
    );
  }
});
