import assert from "node:assert/strict";
import test from "node:test";
import {
  getAuthLandingPath,
  selectAuthenticationBrand,
  isAuthProfileRouteAllowed,
} from "./authLanding";

test("DBAC accounts without Dunn restaurant access land on Shopify without synthetic brands", () => {
  for (const capability of ["dbac.sales.read", "dbac.sales.manage"]) {
    const user = {
      role: "viewer",
      accessProfile: "dbac_reporting",
      accessibleBrands: [],
      capabilities: [capability],
    };
    assert.equal(getAuthLandingPath(user), "/app/analytics/shopify-sales");
    assert.equal(selectAuthenticationBrand(user, "dunn_brothers"), null);
    assert.deepEqual(user.accessibleBrands, []);
  }
});

test("existing Dunn landing stays unchanged and reporting cannot select Rusty", () => {
  assert.equal(
    getAuthLandingPath({
      accessibleBrands: ["dunn_brothers"],
      capabilities: ["analytics.read"],
    }),
    "/app/analytics/daily-sales",
  );
  const user = {
    role: "viewer",
    accessProfile: "dbac_reporting",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
  };
  assert.equal(selectAuthenticationBrand(user, "rusty_taco"), "dunn_brothers");
  assert.equal(
    selectAuthenticationBrand({ ...user, role: "admin" }, "rusty_taco"),
    "rusty_taco",
  );
});

test("profile blocks direct unrelated routes and preserves Weekly store drilldown", () => {
  const user = { role: "viewer", accessProfile: "dbac_reporting" };
  for (const path of [
    "/app/analytics/daily-sales",
    "/app/analytics/weekly-sales",
    "/app/analytics/hourly-sales",
    "/app/analytics/shopify-sales",
    "/app/analytics/dbac-sales",
    "/app/analytics/store/[storeId]",
  ]) {
    assert.equal(isAuthProfileRouteAllowed(user, path), true);
  }
  for (const path of [
    "/app/analytics/reciprofity-recipes",
    "/app/analytics/store-profiles",
    "/admin/data-validation",
    "/app/analytics/export-data",
  ]) {
    assert.equal(isAuthProfileRouteAllowed(user, path), false);
    assert.equal(
      isAuthProfileRouteAllowed({ ...user, role: "admin" }, path),
      true,
    );
    assert.equal(
      isAuthProfileRouteAllowed({ ...user, accessProfile: "standard" }, path),
      true,
    );
  }
});

test("account reporting lands on authorized modules without assuming Daily Sales", () => {
  const user = {
    role: "viewer",
    accessProfile: "dbac_reporting",
    accessibleBrands: ["rusty_taco"],
    capabilities: ["analytics.read"],
    access: {
      version: 2 as const,
      selectedContext: "account",
      contexts: [],
      canManagePlatform: false,
      canManageTeam: false,
      effectiveModulesByBrand: { rusty_taco: ["weekly-sales"] },
    },
  };
  assert.equal(getAuthLandingPath(user), "/app/analytics");
  assert.equal(selectAuthenticationBrand(user, "rusty_taco"), "rusty_taco");
  assert.equal(isAuthProfileRouteAllowed(user, "/app/analytics"), true);
});

test("franchisee login selects a permitted hourly brand and respects limited or mixed roles", () => {
  const access = {
    version: 2 as const,
    selectedContext: "account",
    canManagePlatform: false,
    canManageTeam: false,
    contexts: [
      {
        key: "organization:1",
        kind: "organization" as const,
        label: "Excelsior",
        role: "viewer",
      },
    ],
    effectiveModulesByBrand: {
      dunn_brothers: ["hourly-sales"],
      rusty_taco: ["weekly-sales"],
    },
  };
  const user = { access, accessibleBrands: ["rusty_taco", "dunn_brothers"] };
  for (const role of ["owner", "admin", "viewer"]) {
    assert.equal(
      getAuthLandingPath({
        ...user,
        access: { ...access, contexts: [{ ...access.contexts[0], role }] },
      }),
      "/app/analytics/hourly-sales",
    );
  }
  assert.equal(
    selectAuthenticationBrand(user, "rusty_taco", true),
    "dunn_brothers",
  );
  assert.equal(selectAuthenticationBrand(user, "rusty_taco"), "rusty_taco");
  assert.equal(
    getAuthLandingPath({ ...user, accessibleBrands: ["rusty_taco"] }),
    "/app/analytics",
  );
  for (const kind of ["platform", "staff", "dbac"] as const) {
    assert.equal(
      getAuthLandingPath({
        ...user,
        access: {
          ...access,
          contexts: [
            ...access.contexts,
            { key: kind, label: kind, kind, role: kind },
          ],
        },
      }),
      "/app/analytics",
    );
  }
});
