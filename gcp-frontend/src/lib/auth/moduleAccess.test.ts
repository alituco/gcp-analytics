import assert from "node:assert/strict";
import test from "node:test";

import { getAnalyticsModuleAccess } from "./moduleAccess";

const VIEWER_CAPABILITIES = ["analytics.read", "dunn.lto.export"];

test("multi-brand viewer gets the Dunn labor route while Dunn is selected", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/dunn-plum-labor-report");
});

test("multi-brand viewer keeps the existing Rusty labor route when Rusty is selected", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "rusty_taco");
  assert.equal(access.href, "/app/analytics/rusty-plum-labor-report");
});

test("multi-brand user sees a Dunn-only module while Rusty is selected", () => {
  const access = getAnalyticsModuleAccess("dunn-lto-campaigns", {
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["analytics.read", "dunn.lto.manage"],
    selectedBrand: "rusty_taco",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
});

test("single-brand Dunn viewer can access the Dunn labor report", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/dunn-plum-labor-report");
});

test("Dunn viewer can access the staging Reciprofity recipe viewer", () => {
  const access = getAnalyticsModuleAccess("reciprofity-recipes", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "staging",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/reciprofity-recipes");
});

test("Reciprofity recipe viewer rejects a Rusty-only viewer", () => {
  const access = getAnalyticsModuleAccess("reciprofity-recipes", {
    accessibleBrands: ["rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    releaseChannel: "staging",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "brand_unavailable");
});

test("production exposes the Reciprofity recipe viewer to a Dunn viewer", () => {
  const access = getAnalyticsModuleAccess("reciprofity-recipes", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/reciprofity-recipes");
});

test("staging exposes historical checks to a Dunn viewer", () => {
  const access = getAnalyticsModuleAccess("dunn-historical-checks", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "staging",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/dunn-historical-checks");
});

test("historical checks rejects a Rusty-only viewer", () => {
  const access = getAnalyticsModuleAccess("dunn-historical-checks", {
    accessibleBrands: ["rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    releaseChannel: "staging",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "brand_unavailable");
});

test("production hides the historical checks development module", () => {
  const access = getAnalyticsModuleAccess("dunn-historical-checks", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "release_channel");
});

test("explicit route brand overrides remain strict", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    brandOverride: "rusty_taco",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.activeBrand, "rusty_taco");
  assert.equal(access.reason, "brand_unavailable");
});

test("Dunn labor route rejects a Rusty-only viewer", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    brandOverride: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.reason, "brand_unavailable");
});

test("capability restrictions still apply to multi-brand users", () => {
  const access = getAnalyticsModuleAccess("franchisee-invoices", {
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "capability_missing");
});

test("production still hides development modules", () => {
  const access = getAnalyticsModuleAccess("annual-sales", {
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "release_channel");
});

test("brand-specific hrefs follow the selected supported brand", () => {
  const access = getAnalyticsModuleAccess("data-validation", {
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["analytics.read", "data_validation.admin"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/admin/data-validation/dunn");
});
