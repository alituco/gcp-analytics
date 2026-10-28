import assert from "node:assert/strict";
import test from "node:test";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import {
  getAnalyticsModuleAccess,
  type ModuleAccessContext,
} from "@/src/lib/auth/moduleAccess";
import { filterMenuItemsForAccess } from "@/shared/layouts-components/sidebar/navAccess";
import {
  BRAND_SELECTION_EVENT,
  clearSelectedBrand,
  getSelectedBrand,
  setSelectedBrand,
} from "@/src/lib/auth/brandSelection";

const context: ModuleAccessContext = {
  role: "admin",
  accessibleBrands: ["dunn_brothers", "rusty_taco", "mooyah"],
  selectedBrand: "mooyah",
  capabilities: [
    "analytics.read",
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

test("Mooyah-only catalog viewer navigation shows recipes and hides other analytics and admin modules", () => {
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
      recipeCatalogBrands: ["mooyah"],
      capabilities: ["analytics.read"],
      selectedBrand: "mooyah",
      releaseChannel: "staging",
    },
  );
  assert.deepEqual(menu, [
    {
      title: "Recipe Viewer",
      moduleId: "reciprofity-recipes",
      path: "/app/analytics/reciprofity-recipes?brand=mooyah",
    },
  ]);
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

test("brand selection changes persist and notify navigation immediately", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const values = new Map<string, string>();
  const events: string[] = [];
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  try {
    setSelectedBrand("mooyah");
    assert.equal(getSelectedBrand(), "mooyah");
    setSelectedBrand("dunn_brothers");
    assert.equal(getSelectedBrand(), "dunn_brothers");
    clearSelectedBrand();
    assert.equal(getSelectedBrand(), null);
    assert.deepEqual(events, [
      BRAND_SELECTION_EVENT,
      BRAND_SELECTION_EVENT,
      BRAND_SELECTION_EVENT,
    ]);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (oldStorage)
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
