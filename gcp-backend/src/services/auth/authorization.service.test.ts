import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { pool } from "../../config/db";
import type { DbUser } from "../../repositories/users.repo";

type AuthorizationService = typeof import("./authorization.service");

type AuthScenario = {
  user: DbUser;
  accessibleBrands: string[];
};

const priorAdminRoles = process.env.AUTH_ADMIN_ROLES;
const priorExportEmails = process.env.DUNN_LTO_EXPORT_EMAILS;
const priorPreviewEmails = process.env.AUTH_FEATURE_PREVIEW_EMAILS;

// The authorization service snapshots these settings at module load, so make
// the test independent of a developer's local environment before importing it.
process.env.AUTH_ADMIN_ROLES = "admin";
process.env.DUNN_LTO_EXPORT_EMAILS = "jgregory@galacapitalpartners.com";
process.env.AUTH_FEATURE_PREVIEW_EMAILS = "preview@example.com";

let buildRequestAuthContext: AuthorizationService["buildRequestAuthContext"];

test.before(async () => {
  ({ buildRequestAuthContext } = await import("./authorization.service"));
});

test.after(() => {
  if (priorAdminRoles === undefined) delete process.env.AUTH_ADMIN_ROLES;
  else process.env.AUTH_ADMIN_ROLES = priorAdminRoles;

  if (priorExportEmails === undefined)
    delete process.env.DUNN_LTO_EXPORT_EMAILS;
  else process.env.DUNN_LTO_EXPORT_EMAILS = priorExportEmails;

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
    ...overrides,
  };
}

function mockAuthorizationQueries(t: TestContext, scenario: AuthScenario) {
  t.mock.method(pool, "query", async (query: unknown, values?: unknown[]) => {
    const sql =
      typeof query === "string"
        ? query
        : String((query as { text?: unknown })?.text ?? "");

    if (/\bFROM\s+users\b/i.test(sql)) {
      return { rows: [scenario.user] };
    }

    if (/ORDER\s+BY\s+brand_key/i.test(sql)) {
      return {
        rows: scenario.accessibleBrands.map((brandKey) => ({
          brand_key: brandKey,
        })),
      };
    }

    if (/\)\s+base\s+LEFT\s+JOIN\s+public\.store_site_profile/i.test(sql)) {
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
}

test("admin without Dunn brand access keeps export but cannot manage LTO campaigns", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({ role: "admin" }),
    accessibleBrands: ["rusty_taco"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("dunn.lto.export"), true);
  assert.equal(authz.hasCapability("dunn.lto.manage"), false);
});

test("export-email allowlist does not grant LTO campaign management", async (t) => {
  mockAuthorizationQueries(t, {
    user: dbUser({
      email: "JGregory@GalaCapitalPartners.com",
      role: "viewer",
    }),
    accessibleBrands: ["dunn_brothers"],
  });

  const authz = await buildRequestAuthContext(100);

  assert.ok(authz);
  assert.equal(authz.hasCapability("dunn.lto.export"), true);
  assert.equal(authz.hasCapability("dunn.lto.manage"), false);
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
  assert.equal(authz.hasCapability("features.preview"), false);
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
