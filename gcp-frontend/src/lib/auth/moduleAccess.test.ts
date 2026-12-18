import assert from "node:assert/strict";
import test from "node:test";

import { dailyReportBrands, getAnalyticsModuleAccess } from "./moduleAccess";
import { plumIngestionBrands } from "@/src/features/plumIngestionSettings/api/types";
import { buildAnalyticsHomeModel } from "@/src/features/analyticsHome/model";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import { filterMenuItemsForAccess } from "@/shared/layouts-components/sidebar/navAccess";

const VIEWER_CAPABILITIES = ["analytics.read", "dunn.lto.export"];

test("Plum settings and the brand switcher follow ingestion capabilities even before a store opens", () => {
  const operator = {
    role: "admin",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["rusty.plum.admin", "dunn.plum.admin", "mooyah.plum.admin"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production" as const,
  };
  const feature = "plum-ingestion-settings";
  assert.equal(getAnalyticsModuleAccess(feature, operator).allowed, true);
  assert.deepEqual(plumIngestionBrands(operator.capabilities), [
    "rusty_taco",
    "dunn_brothers",
    "mooyah",
  ]);

  const onboarding = {
    ...operator,
    accessibleBrands: [],
    capabilities: ["mooyah.plum.admin"],
  };
  assert.equal(getAnalyticsModuleAccess(feature, onboarding).allowed, true);
  assert.deepEqual(plumIngestionBrands(onboarding.capabilities), ["mooyah"]);
  assert.equal(
    getAnalyticsModuleAccess("daily-reports", onboarding).allowed,
    false,
  );

  assert.deepEqual(plumIngestionBrands(["rusty.plum.admin"]), ["rusty_taco"]);
  const viewer = {
    ...operator,
    accessibleBrands: ["mooyah"],
    capabilities: ["analytics.read"],
  };
  assert.deepEqual(plumIngestionBrands(viewer.capabilities), []);
  assert.equal(getAnalyticsModuleAccess(feature, viewer).allowed, false);
});

test("MOOYAH corporate viewers discover only the sales reports granted to their active account", () => {
  const sales = ["daily-sales", "weekly-sales", "hourly-sales"] as const;
  for (const selectedContext of ["account", "staff"]) {
    for (const grants of [[], ["weekly-sales"], [...sales]]) {
      const viewer = {
        role: "viewer",
        capabilities: ["analytics.read"],
        accessibleBrands: ["mooyah"],
        selectedBrand: "mooyah",
        releaseChannel: "production" as const,
        access: {
          version: 2 as const,
          selectedContext,
          contexts: [],
          canManagePlatform: false,
          canManageTeam: false,
          effectiveModulesByBrand: { mooyah: grants },
        },
      };
      const home = buildAnalyticsHomeModel(viewer);
      assert.deepEqual(
        home.reports.map((card) => card.entry.id),
        grants,
      );
      assert.deepEqual(home.brands, grants.length ? ["mooyah"] : []);
      assert.deepEqual(home.adminTools, []);
      assert.deepEqual(home.development, []);
      for (const id of [
        ...sales,
        "reciprofity-recipes",
        "daily-reports",
      ] as const) {
        assert.equal(
          getAnalyticsModuleAccess(id, viewer).allowed,
          grants.includes(id),
        );
      }
      assert.deepEqual(
        filterMenuItemsForAccess(
          sales.map((moduleId) => ({ moduleId })),
          viewer,
        ).map(({ moduleId }) => moduleId),
        grants,
      );
    }
  }
});

test("Daily Reports requires platform authority even with legacy admin capabilities or stale grants", () => {
  const id = "daily-reports";
  const brands = ["rusty_taco", "dunn_brothers", "mooyah"] as const;
  const context = {
    role: "admin",
    capabilities: ["rusty.plum.admin", "dunn.plum.admin", "mooyah.plum.admin"],
    accessibleBrands: brands,
  };
  const platform = {
    version: 2 as const,
    selectedContext: "account",
    contexts: [],
    canManagePlatform: true,
    canManageTeam: true,
    effectiveModulesByBrand: Object.fromEntries(
      brands.map((brand) => [brand, [id]]),
    ),
  };
  const nav = [{ moduleId: id } as const];
  assert.deepEqual(dailyReportBrands(null), []);
  for (const access of [
    undefined,
    { ...platform, canManagePlatform: false },
    { ...platform, selectedContext: "staff" },
    { ...platform, selectedContext: "organization:3" },
    { ...platform, selectedContext: null },
  ]) {
    for (const role of ["admin", "viewer"]) {
      const denied = { ...context, role, access };
      assert.deepEqual(dailyReportBrands(denied), []);
      assert.deepEqual(filterMenuItemsForAccess(nav, denied), []);
      assert.equal(getAnalyticsModuleAccess(id, denied).allowed, false);
      for (const brandOverride of brands)
        assert.equal(
          getAnalyticsModuleAccess(id, { ...denied, brandOverride }).allowed,
          false,
        );
    }
  }
  for (const selectedContext of ["account", "platform"]) {
    const admin = {
      ...context,
      role: "viewer",
      access: { ...platform, selectedContext },
    };
    assert.deepEqual(
      getAnalyticsModuleAccess(id, admin).availableBrands,
      brands,
    );
    assert.equal(filterMenuItemsForAccess(nav, admin).length, 1);
    const rustyOnly = { ...admin, capabilities: ["rusty.plum.admin"] };
    assert.deepEqual(dailyReportBrands(rustyOnly), ["rusty_taco"]);
    assert.equal(
      getAnalyticsModuleAccess(id, {
        ...rustyOnly,
        brandOverride: "dunn_brothers",
      }).allowed,
      false,
    );
    assert.deepEqual(
      dailyReportBrands({
        ...admin,
        access: {
          ...admin.access,
          effectiveModulesByBrand: { dunn_brothers: [id] },
        },
      }),
      ["dunn_brothers", "mooyah"],
    );
  }
});

test("legacy SiteZeus navigation is restricted to administrators", () => {
  const context = {
    accessibleBrands: ["rusty_taco"],
    selectedBrand: "rusty_taco",
    capabilities: ["analytics.read"],
    releaseChannel: "production" as const,
  };
  assert.equal(
    getAnalyticsModuleAccess("site-zeus", { ...context, role: "viewer" })
      .allowed,
    false,
  );
  assert.equal(
    getAnalyticsModuleAccess("site-zeus", { ...context, role: "admin" })
      .allowed,
    true,
  );
});

test("Dunn Item Sales beta is available to standard Dunn viewers while Rusty stays disabled", () => {
  const context = {
    role: "viewer",
    accessProfile: "standard",
    accessibleBrands: ["dunn_brothers", "rusty_taco"],
    capabilities: ["analytics.read"],
    releaseChannel: "production" as const,
  };
  for (const releaseChannel of [
    "development",
    "staging",
    "production",
  ] as const) {
    for (const selectedBrand of ["dunn_brothers", "rusty_taco"]) {
      const access = getAnalyticsModuleAccess("item-sales", {
        ...context,
        releaseChannel,
        selectedBrand,
      });
      assert.equal(access.allowed, true);
      assert.equal(access.activeBrand, "dunn_brothers");
      assert.deepEqual(access.availableBrands, ["dunn_brothers"]);
      assert.equal(access.href, "/app/analytics/item-sales");
    }
    for (const role of ["viewer", "admin"]) {
      assert.equal(
        getAnalyticsModuleAccess("item-sales", {
          ...context,
          releaseChannel,
          role,
          accessibleBrands: ["rusty_taco"],
          selectedBrand: "rusty_taco",
        }).allowed,
        false,
      );
    }
  }
  for (const overrides of [
    { accessibleBrands: [] },
    { capabilities: [] },
    { accessProfile: "dbac_reporting" },
  ]) {
    assert.equal(
      getAnalyticsModuleAccess("item-sales", { ...context, ...overrides })
        .allowed,
      false,
    );
  }
  assert.equal(
    getAnalyticsModuleAccess("item-sales", {
      ...context,
      brandOverride: "rusty_taco",
    }).allowed,
    false,
  );
});

test("Shopify Sales follows server-issued capabilities in every environment", () => {
  for (const role of ["admin", "viewer"]) {
    for (const releaseChannel of [
      "development",
      "staging",
      "production",
    ] as const) {
      for (const accessibleBrands of [["dunn_brothers"], ["rusty_taco"], []]) {
        const base = { role, accessibleBrands, releaseChannel };
        for (const capabilities of [
          [],
          ["analytics.read"],
          ["analytics.read", "features.preview"],
        ]) {
          assert.equal(
            getAnalyticsModuleAccess("dbac-sales", { ...base, capabilities })
              .allowed,
            false,
          );
        }
        for (const capabilities of [
          ["dbac.sales.read"],
          ["dbac.sales.manage"],
        ]) {
          const access = getAnalyticsModuleAccess("dbac-sales", {
            ...base,
            capabilities,
          });
          assert.equal(access.allowed, true);
          assert.equal(access.href, "/app/analytics/shopify-sales");
          assert.equal(access.activeBrand, null);
          assert.deepEqual(access.availableBrands, []);
          assert.deepEqual(base.accessibleBrands, accessibleBrands);
        }
      }
    }
  }
});

test("server-authorized admins retain their normal modules and can open Shopify", () => {
  const context = {
    role: "admin",
    accessProfile: "standard",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: [
      "analytics.read",
      "dbac.sales.read",
      "dbac.sales.manage",
      "data_validation.admin",
      "dunn.lto.export",
      "dunn.lto.manage",
      "dunn.plum.admin",
      "rusty.plum.admin",
      "store_profiles.edit",
    ],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production" as const,
  };
  for (const id of [
    "dbac-sales",
    "daily-sales",
    "weekly-sales",
    "hourly-sales",
    "reciprofity-recipes",
    "export-data",
    "store-profiles",
    "data-validation",
    "ezcater-connection",
    "ezcater-overview",
  ] as const) {
    assert.equal(getAnalyticsModuleAccess(id, context).allowed, true, id);
  }
  assert.deepEqual(context.accessibleBrands, ["rusty_taco", "dunn_brothers"]);
});

test("standard viewer DBAC grants add Shopify without changing restaurant or admin access", () => {
  const context = {
    role: "viewer",
    accessProfile: "standard",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: VIEWER_CAPABILITIES,
    selectedBrand: "rusty_taco",
    releaseChannel: "production" as const,
  };
  const allowedIds = (capabilities: string[]) =>
    ANALYTICS_REGISTRY.filter(
      (entry) =>
        getAnalyticsModuleAccess(entry, { ...context, capabilities }).allowed,
    )
      .map((entry) => entry.id)
      .sort();
  const existing = allowedIds(context.capabilities);
  assert.equal(existing.includes("dbac-sales"), false);
  assert.ok(existing.includes("reciprofity-recipes"));

  for (const grant of [
    ["dbac.sales.read"],
    ["dbac.sales.read", "dbac.sales.manage"],
  ]) {
    const capabilities = [...context.capabilities, ...grant];
    assert.deepEqual(
      allowedIds(capabilities),
      [...existing, "dbac-sales"].sort(),
    );
    for (const id of ["daily-sales", "weekly-sales", "hourly-sales"] as const) {
      assert.deepEqual(
        getAnalyticsModuleAccess(id, { ...context, capabilities })
          .availableBrands,
        ["rusty_taco", "dunn_brothers"],
      );
    }
    for (const id of [
      "data-validation",
      "dunn-lto-campaigns",
      "plum-ingestion-settings",
      "ezcater-connection",
      "cogs-items",
    ] as const) {
      assert.equal(
        getAnalyticsModuleAccess(id, { ...context, capabilities }).allowed,
        false,
        id,
      );
    }
  }
  assert.deepEqual(context.accessibleBrands, ["rusty_taco", "dunn_brothers"]);
  assert.deepEqual(context.capabilities, ["analytics.read", "dunn.lto.export"]);
});

test("DBAC reporting profile exposes exactly four modules and Dunn restaurant views", () => {
  const context = {
    role: "viewer",
    accessProfile: "dbac_reporting",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: [
      "analytics.read",
      "dbac.sales.read",
      "features.preview",
      "store_profiles.edit",
      "dunn.lto.manage",
    ],
    selectedBrand: "rusty_taco",
    releaseChannel: "production" as const,
  };
  const allowed = ANALYTICS_REGISTRY.filter(
    (entry) => getAnalyticsModuleAccess(entry, context).allowed,
  )
    .map((entry) => entry.id)
    .sort();
  assert.deepEqual(allowed, [
    "daily-sales",
    "dbac-sales",
    "hourly-sales",
    "weekly-sales",
  ]);
  for (const id of ["daily-sales", "weekly-sales", "hourly-sales"] as const) {
    assert.deepEqual(getAnalyticsModuleAccess(id, context).availableBrands, [
      "dunn_brothers",
    ]);
    assert.equal(
      getAnalyticsModuleAccess(id, { ...context, brandOverride: "rusty_taco" })
        .allowed,
      false,
    );
    assert.equal(
      getAnalyticsModuleAccess(id, { ...context, accessibleBrands: [] })
        .allowed,
      false,
    );
  }
  assert.equal(
    getAnalyticsModuleAccess("dbac-sales", { ...context, accessibleBrands: [] })
      .allowed,
    true,
  );
  assert.equal(
    getAnalyticsModuleAccess("export-data", { ...context, role: "admin" })
      .allowed,
    true,
  );
});

test("navigation and header search use the same profile and capability policy as routes", () => {
  const items = [
    {
      title: "Analytics",
      children: ANALYTICS_REGISTRY.map((entry) => ({
        moduleId: entry.id,
        title: entry.title,
        path: entry.href,
      })),
    },
    { title: "Unregistered report", path: "/app/analytics/secret" },
  ];
  const context = {
    role: "viewer",
    accessProfile: "dbac_reporting",
    accessibleBrands: ["dunn_brothers"],
    capabilities: ["analytics.read", "dbac.sales.read"],
  };
  const filtered = filterMenuItemsForAccess(items, context);
  assert.equal(filtered.length, 1);
  assert.deepEqual(filtered[0].children?.map((item) => item.moduleId).sort(), [
    "daily-sales",
    "dbac-sales",
    "hourly-sales",
    "weekly-sales",
  ]);
  const normalDunn = filterMenuItemsForAccess(items, {
    ...context,
    accessProfile: "standard",
    capabilities: ["analytics.read"],
  });
  assert.equal(
    normalDunn[0].children?.some((item) => item.moduleId === "dbac-sales"),
    false,
  );
  assert.equal(
    normalDunn[0].children?.some(
      (item) => item.moduleId === "reciprofity-recipes",
    ),
    true,
  );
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
