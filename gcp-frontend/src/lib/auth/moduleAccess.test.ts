import assert from "node:assert/strict";
import test from "node:test";

import { getAnalyticsModuleAccess } from "./moduleAccess";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import { getBrandLandingPage } from "./brandSelection";

const VIEWER_CAPABILITIES = ["analytics.read", "dunn.lto.export"];

test("Mooyah admin recipe navigation uses its normalized catalog without exposing other modules", () => {
  for (const releaseChannel of [
    "development",
    "staging",
    "production",
  ] as const) {
    const context = {
      role: "admin",
      accessibleBrands: ["mooyah"],
      capabilities: ["analytics.read"],
      selectedBrand: "mooyah",
      brandOverride: "mooyah" as const,
      releaseChannel,
    };
    const access = getAnalyticsModuleAccess("reciprofity-recipes", context);
    assert.equal(access.allowed, true);
    assert.equal(
      access.href,
      "/app/analytics/reciprofity-recipes?brand=mooyah",
    );
    assert.deepEqual(access.availableBrands, ["mooyah"]);
    for (const entry of ANALYTICS_REGISTRY) {
      if (entry.id === "reciprofity-recipes") continue;
      assert.equal(
        getAnalyticsModuleAccess(entry, context).allowed,
        false,
        entry.id,
      );
    }
    for (const overrides of [
      { role: "viewer" },
      { accessibleBrands: ["dunn_brothers"] },
      { capabilities: [] },
    ]) {
      assert.equal(
        getAnalyticsModuleAccess("reciprofity-recipes", {
          ...context,
          ...overrides,
        }).allowed,
        false,
      );
    }
  }
});

test("explicit Mooyah catalog viewers can read only the recipe module", () => {
  for (const releaseChannel of [
    "development",
    "staging",
    "production",
  ] as const) {
    const context = {
      role: "viewer",
      accessibleBrands: ["mooyah"],
      recipeCatalogBrands: ["mooyah"],
      capabilities: ["analytics.read"],
      selectedBrand: "mooyah",
      releaseChannel,
    };
    for (const entry of ANALYTICS_REGISTRY) {
      assert.equal(
        getAnalyticsModuleAccess(entry, context).allowed,
        entry.id === "reciprofity-recipes",
        entry.id,
      );
    }
    const access = getAnalyticsModuleAccess("reciprofity-recipes", context);
    assert.equal(access.activeBrand, "mooyah");
    assert.equal(access.href, getBrandLandingPage("mooyah"));
    assert.deepEqual(access.availableBrands, ["mooyah"]);

    for (const overrides of [
      { recipeCatalogBrands: undefined },
      { recipeCatalogBrands: [] },
      { recipeCatalogBrands: ["dunn_brothers"] },
      { accessibleBrands: [] },
      { capabilities: [] },
      { role: undefined },
      { role: "manager" },
      { brandOverride: "dunn_brothers" as const },
      { brandOverride: "rusty_taco" as const },
    ]) {
      assert.equal(
        getAnalyticsModuleAccess("reciprofity-recipes", {
          ...context,
          ...overrides,
        }).allowed,
        false,
        JSON.stringify(overrides),
      );
    }
  }
});

test("catalog grants do not bypass administrator module or brand restrictions", () => {
  const context = {
    role: "viewer",
    accessibleBrands: ["mooyah"],
    recipeCatalogBrands: ["mooyah"],
    capabilities: ["analytics.read", "features.preview"],
    selectedBrand: "mooyah",
    releaseChannel: "staging" as const,
  };
  const recipeModule = ANALYTICS_REGISTRY.find(
    (entry) => entry.id === "reciprofity-recipes",
  )!;
  for (const restriction of [
    { adminOnly: true },
    { beta: true },
    { adminOnlyBrands: ["mooyah"] as const },
  ]) {
    assert.equal(
      getAnalyticsModuleAccess({ ...recipeModule, ...restriction }, context)
        .allowed,
      false,
    );
  }
});

test("adding Mooyah leaves Dunn recipe viewer access and default landing unchanged", () => {
  const access = getAnalyticsModuleAccess("reciprofity-recipes", {
    role: "viewer",
    accessibleBrands: ["dunn_brothers", "mooyah"],
    capabilities: ["analytics.read"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });
  assert.equal(access.allowed, true);
  assert.equal(access.href, "/app/analytics/reciprofity-recipes");
  assert.deepEqual(access.availableBrands, ["dunn_brothers"]);
  assert.equal(
    getBrandLandingPage("mooyah"),
    "/app/analytics/reciprofity-recipes?brand=mooyah",
  );
  assert.equal(
    getBrandLandingPage("dunn_brothers"),
    "/app/analytics/daily-sales",
  );
  assert.equal(getBrandLandingPage("rusty_taco"), "/app/analytics/daily-sales");
});

test("Shopify Sales beta is available to Dunn analytics administrators in every environment", () => {
  const base = {
    role: "admin",
    accessibleBrands: ["dunn_brothers"],
    capabilities: ["analytics.read"],
    brandOverride: "dunn_brothers" as const,
  };
  for (const releaseChannel of [
    "development",
    "staging",
    "production",
  ] as const) {
    const access = getAnalyticsModuleAccess("dbac-sales", {
      ...base,
      releaseChannel,
    });
    assert.equal(access.allowed, true);
    assert.equal(access.activeBrand, "dunn_brothers");
    assert.equal(access.href, "/app/analytics/shopify-sales");

    for (const overrides of [
      { role: "viewer", capabilities: ["analytics.read", "features.preview"] },
      { role: undefined },
      { capabilities: [] },
      { accessibleBrands: ["rusty_taco"] },
      { accessibleBrands: [] },
      { brandOverride: "rusty_taco" as const },
    ]) {
      assert.equal(
        getAnalyticsModuleAccess("dbac-sales", {
          ...base,
          releaseChannel,
          ...overrides,
        }).allowed,
        false,
      );
    }
  }
});

test("Shopify Sales navigation selects authorized Dunn access when Rusty is selected", () => {
  const access = getAnalyticsModuleAccess("dbac-sales", {
    role: "admin",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["analytics.read"],
    selectedBrand: "rusty_taco",
    releaseChannel: "production",
  });
  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.deepEqual(access.availableBrands, ["dunn_brothers"]);
});

test("ezCater beta overview and connection are admin-only in every environment", () => {
  for (const id of ["ezcater-overview", "ezcater-connection"] as const) {
    for (const releaseChannel of [
      "development",
      "staging",
      "production",
    ] as const) {
      assert.equal(
        getAnalyticsModuleAccess(id, {
          role: "viewer",
          accessibleBrands: ["dunn_brothers"],
          capabilities: ["analytics.read", "features.preview"],
          releaseChannel,
        }).allowed,
        false,
      );
    }
  }
  for (const brand of ["rusty_taco", "dunn_brothers"] as const) {
    const access = getAnalyticsModuleAccess("ezcater-overview", {
      role: "admin",
      accessibleBrands: [brand],
      capabilities: ["analytics.read"],
      selectedBrand: brand,
      releaseChannel: "production",
    });
    assert.equal(access.allowed, true);
    assert.equal(access.activeBrand, brand);
  }
  assert.equal(
    getAnalyticsModuleAccess("ezcater-overview", {
      accessibleBrands: [],
      capabilities: ["analytics.read"],
      selectedBrand: null,
      releaseChannel: "production",
    }).allowed,
    false,
  );
});

test("COGS Item Pricing is an admin-only Rusty beta module", () => {
  for (const releaseChannel of [
    "development",
    "staging",
    "production",
  ] as const) {
    assert.equal(
      getAnalyticsModuleAccess("cogs-items", {
        role: "viewer",
        accessibleBrands: ["rusty_taco"],
        capabilities: ["analytics.read", "features.preview"],
        selectedBrand: "rusty_taco",
        releaseChannel,
      }).allowed,
      false,
    );
  }

  const adminAccess = getAnalyticsModuleAccess("cogs-items", {
    role: "admin",
    accessibleBrands: ["rusty_taco"],
    capabilities: ["analytics.read"],
    selectedBrand: "rusty_taco",
    releaseChannel: "production",
  });
  assert.equal(adminAccess.allowed, true);
  assert.equal(adminAccess.activeBrand, "rusty_taco");
  assert.equal(adminAccess.href, "/app/analytics/cogs-items");

  assert.equal(
    getAnalyticsModuleAccess("cogs-items", {
      role: "admin",
      accessibleBrands: ["dunn_brothers"],
      capabilities: ["analytics.read"],
      selectedBrand: "dunn_brothers",
      releaseChannel: "production",
    }).allowed,
    false,
  );
});

test("Dunn Hot / Cold Analysis is production-ready for Dunn analytics viewers", () => {
  const access = getAnalyticsModuleAccess("dunn-hot-cold-analysis", {
    role: "viewer",
    accessibleBrands: ["dunn_brothers"],
    capabilities: ["analytics.read"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });
  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/dunn-hot-cold-analysis");

  assert.equal(
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", {
      role: "viewer",
      accessibleBrands: ["dunn_brothers"],
      capabilities: [],
      selectedBrand: "dunn_brothers",
      releaseChannel: "production",
    }).allowed,
    false,
  );

  assert.equal(
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", {
      role: "viewer",
      accessibleBrands: ["rusty_taco"],
      capabilities: ["analytics.read"],
      selectedBrand: "rusty_taco",
      releaseChannel: "production",
    }).allowed,
    false,
  );
});

test("multi-brand viewer falls back to the Rusty labor route while Dunn is selected", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "rusty_taco");
  assert.equal(access.href, "/app/analytics/rusty-plum-labor-report");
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

test("single-brand Dunn viewer cannot access the disabled Dunn labor report", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.reason, "brand_unavailable");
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

test("staging exposes Dunn QU Checks to a Dunn viewer", () => {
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

test("Dunn QU Checks rejects a Rusty-only viewer", () => {
  const access = getAnalyticsModuleAccess("dunn-historical-checks", {
    accessibleBrands: ["rusty_taco"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    releaseChannel: "staging",
  });

  assert.equal(access.allowed, false);
  assert.equal(access.reason, "brand_unavailable");
});

test("production exposes Dunn QU Checks to a Dunn viewer", () => {
  const access = getAnalyticsModuleAccess("dunn-historical-checks", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  });

  assert.equal(access.allowed, true);
  assert.equal(access.activeBrand, "dunn_brothers");
  assert.equal(access.href, "/app/analytics/dunn-historical-checks");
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

test("Dunn labor route rejects a Dunn viewer while the brand report is disabled", () => {
  const access = getAnalyticsModuleAccess("rusty-plum-labor-report", {
    accessibleBrands: ["dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "dunn_brothers",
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
