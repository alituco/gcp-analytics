import assert from "node:assert/strict";
import test from "node:test";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import {
  getAnalyticsModuleAccess,
  type ModuleAccessContext,
} from "@/src/lib/auth/moduleAccess";
import { filterMenuItemsForAccess } from "@/shared/layouts-components/sidebar/navAccess";
import { buildAnalyticsHomeModel } from "@/src/features/analyticsHome/model";

const context: ModuleAccessContext = {
  role: "admin",
  accessibleBrands: ["dunn_brothers", "rusty_taco", "mooyah"],
  selectedBrand: "mooyah",
  capabilities: [
    "analytics.read",
    "mooyah.recipes.manage",
    "features.preview",
    "data_validation.admin",
    "dunn.lto.manage",
    "dunn.lto.export",
    "store_profiles.edit",
  ],
  releaseChannel: "staging",
};

test("selecting Mooyah keeps authorized modules available to a multi-brand administrator", () => {
  const visible = ANALYTICS_REGISTRY.filter(
    (entry) => getAnalyticsModuleAccess(entry, context).allowed,
  );
  assert.deepEqual(
    visible.map((entry) => entry.id),
    ANALYTICS_REGISTRY.filter(
      (entry) =>
        getAnalyticsModuleAccess(entry, {
          ...context,
          selectedBrand: "dunn_brothers",
        }).allowed,
    ).map((entry) => entry.id),
  );
  assert.equal(
    getAnalyticsModuleAccess("reciprofity-recipes", context).activeBrand,
    "mooyah",
  );
  assert.equal(
    getAnalyticsModuleAccess("daily-sales", context).activeBrand,
    "dunn_brothers",
  );
  assert.equal(
    getAnalyticsModuleAccess("rusty-plum-labor-report", context).activeBrand,
    "rusty_taco",
  );
});

test("Mooyah navigation retains authorized dashboards, analytics and admin links", () => {
  const menu = filterMenuItemsForAccess(
    [
      { menutitle: "MAIN" },
      { title: "Recipe Viewer", moduleId: "reciprofity-recipes", path: "/old" },
      {
        title: "Dashboards",
        children: [
          { title: "Daily Sales", moduleId: "daily-sales" },
          { title: "All Analytics", path: "/app/analytics" },
        ],
      },
      { title: "Data Validation", moduleId: "data-validation" },
      { menutitle: "ADMIN TOOLS" },
    ],
    context,
  );
  assert.equal(menu.length, 5);
  assert.equal(menu[1].title, "Recipe Viewer");
  assert.equal(menu[1].path, "/app/analytics/reciprofity-recipes?brand=mooyah");
  assert.deepEqual(
    menu[2].children?.map((item) => ({ title: item.title, path: item.path })),
    [
      { title: "Daily Sales", path: "/app/analytics/daily-sales" },
      { title: "All Analytics", path: "/app/analytics" },
    ],
  );
  assert.equal(menu[3].path, "/admin/data-validation/dunn");
});

test("Mooyah-only access does not authorize Dunn or Rusty modules", () => {
  const mooyahOnly = { ...context, accessibleBrands: ["mooyah"] };
  for (const entry of ANALYTICS_REGISTRY) {
    assert.equal(
      getAnalyticsModuleAccess(entry, mooyahOnly).allowed,
      entry.id === "reciprofity-recipes",
      entry.id,
    );
  }
  for (const brandOverride of ["dunn_brothers", "rusty_taco"] as const) {
    assert.equal(
      getAnalyticsModuleAccess("daily-sales", {
        ...mooyahOnly,
        brandOverride,
      }).allowed,
      false,
    );
  }
});

test("MOOYAH catalog remains hidden for viewers with MOOYAH reporting access", () => {
  const menu = filterMenuItemsForAccess(
    [
      { title: "Recipe Viewer", moduleId: "reciprofity-recipes" },
      {
        title: "Dashboards",
        children: [
          { title: "Daily Sales", moduleId: "daily-sales" },
          { title: "Shopify Sales", moduleId: "dbac-sales" },
        ],
      },
      { title: "Data Validation", moduleId: "data-validation" },
      { title: "Users", adminOnly: true },
    ],
    {
      role: "viewer",
      accessibleBrands: ["mooyah"],
      capabilities: ["analytics.read"],
      selectedBrand: "mooyah",
      releaseChannel: "staging",
    },
  );
  assert.deepEqual(menu, []);
});

test("an explicit Mooyah route cannot fall back to another brand's unsupported module", () => {
  for (const entry of ANALYTICS_REGISTRY) {
    if (entry.id === "reciprofity-recipes") continue;
    const access = getAnalyticsModuleAccess(entry, {
      ...context,
      brandOverride: "mooyah",
    });
    assert.equal(access.allowed, false, entry.id);
    assert.equal(access.activeBrand, "mooyah", entry.id);
  }
});

test("explicit authorized Dunn links still work while Mooyah is selected", () => {
  assert.equal(
    getAnalyticsModuleAccess("dunn-historical-checks", {
      ...context,
      brandOverride: "dunn_brothers",
    }).allowed,
    true,
  );
  assert.equal(
    getAnalyticsModuleAccess("dunn-historical-checks", {
      ...context,
      selectedBrand: "dunn_brothers",
    }).allowed,
    true,
  );
});

test("MOOYAH Recipes is discoverable only with the effective brand grant and catalog capability", () => {
  const moduleId = "reciprofity-recipes";
  const viewer = {
    role: "viewer",
    accessibleBrands: ["mooyah"],
    selectedBrand: "mooyah",
    capabilities: ["analytics.read", "mooyah.recipes.manage"],
    releaseChannel: "production",
    access: {
      version: 2,
      contexts: [],
      selectedContext: "account",
      effectiveModulesByBrand: { mooyah: [moduleId] },
      canManagePlatform: false,
      canManageTeam: false,
    },
  } satisfies ModuleAccessContext;
  const home = buildAnalyticsHomeModel(viewer);
  const href = "/app/analytics/reciprofity-recipes?brand=mooyah";
  assert.deepEqual(
    home.reports.map((card) => card.href),
    [href],
  );
  assert.deepEqual(home.adminTools, []);
  assert.deepEqual(home.development, []);
  assert.deepEqual(
    filterMenuItemsForAccess(
      [
        { moduleId },
        { moduleId: "daily-reports" },
        { moduleId: "itrade-imports" },
      ],
      viewer,
    ),
    [{ moduleId, path: href }],
  );
  const mixed = {
    ...viewer,
    accessibleBrands: ["mooyah", "dunn_brothers"],
    access: {
      ...viewer.access,
      effectiveModulesByBrand: {
        dunn_brothers: [moduleId],
        mooyah: [moduleId],
      },
    },
  };
  assert.deepEqual(getAnalyticsModuleAccess(moduleId, mixed).availableBrands, [
    "dunn_brothers",
    "mooyah",
  ]);
  for (const denied of [
    { ...viewer, capabilities: ["analytics.read"] },
    { ...viewer, accessibleBrands: [] },
    {
      ...mixed,
      access: {
        ...mixed.access,
        effectiveModulesByBrand: {
          dunn_brothers: [moduleId],
          mooyah: ["daily-sales"],
        },
      },
    },
  ]) {
    assert.equal(
      getAnalyticsModuleAccess(moduleId, { ...denied, brandOverride: "mooyah" })
        .allowed,
      false,
    );
  }
});

test("platform admins retain MOOYAH access and only admins can import iTrade data", () => {
  const viewer: ModuleAccessContext = {
    ...context,
    capabilities: [...context.capabilities, "itrade.import"],
    access: {
      version: 2,
      contexts: [],
      selectedContext: null,
      effectiveModulesByBrand: {
        dunn_brothers: ["reciprofity-recipes"],
        mooyah: ["itrade-imports"],
      },
      canManagePlatform: false,
      canManageTeam: false,
    },
  };
  const admin = {
    ...viewer,
    access: { ...viewer.access!, canManagePlatform: true },
  };
  for (const id of ["reciprofity-recipes", "itrade-imports"] as const) {
    assert.equal(
      getAnalyticsModuleAccess(id, { ...viewer, brandOverride: "mooyah" })
        .allowed,
      false,
    );
    assert.equal(
      getAnalyticsModuleAccess(id, { ...admin, brandOverride: "mooyah" })
        .allowed,
      true,
    );
    assert.equal(
      getAnalyticsModuleAccess(id, {
        ...admin,
        capabilities: [],
        brandOverride: "mooyah",
      }).allowed,
      false,
    );
  }
  assert.equal(
    getAnalyticsModuleAccess("reciprofity-recipes", {
      ...viewer,
      brandOverride: "dunn_brothers",
    }).allowed,
    true,
  );
});
