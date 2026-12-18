import assert from "node:assert/strict";
import test from "node:test";
import type { AnalyticsEntry } from "@/src/config/analyticsRegistry";
import {
  accessFetch,
  currentAccountAuthority,
  parseAccessView,
  storeActAsUser,
  type AccessView,
} from "@/src/lib/access/client";
import type { ModuleAccessContext } from "@/src/lib/auth/moduleAccess";
import { buildAnalyticsHomeModel } from "./model";

function v2(
  modules: Record<string, string[]>,
  overrides: Partial<ModuleAccessContext> = {},
): ModuleAccessContext {
  const access: AccessView = {
    version: 2,
    contexts: [],
    selectedContext: "account",
    effectiveModulesByBrand: modules,
    canManagePlatform: false,
    canManageTeam: false,
  };
  return {
    role: "viewer",
    accessibleBrands: Object.keys(modules),
    capabilities: [],
    selectedBrand: "rusty_taco",
    releaseChannel: "staging",
    access,
    ...overrides,
  };
}

test("all brands unions explicit grants and targets a permitted brand per card", () => {
  const context = v2({
    rusty_taco: ["daily-sales", "royalty"],
    dunn_brothers: ["daily-sales", "dunn-hot-cold-analysis"],
  });
  const home = buildAnalyticsHomeModel(context);
  assert.deepEqual(
    home.reports.map((card) => card.entry.id),
    ["daily-sales", "dunn-hot-cold-analysis", "royalty"],
  );
  assert.equal(home.reports[0].targetBrand, "rusty_taco");
  assert.equal(home.reports[1].targetBrand, "dunn_brothers");
  assert.deepEqual(home.reports[1].brands, ["dunn_brothers"]);
  assert.deepEqual(home.counts, {
    all: 3,
    byBrand: { rusty_taco: 2, dunn_brothers: 2 },
  });
  const dunn = buildAnalyticsHomeModel(context, "dunn_brothers");
  assert.deepEqual(
    dunn.reports.map((card) => card.entry.id),
    ["daily-sales", "dunn-hot-cold-analysis"],
  );
  assert.ok(dunn.reports.every((card) => card.targetBrand === "dunn_brothers"));
  assert.deepEqual(dunn.counts, home.counts);
});

test("DBAC uses its separate grant and never manufactures a restaurant brand", () => {
  for (const context of [
    v2({ dbac: ["dbac-sales"] }),
    {
      role: "viewer",
      accessibleBrands: [],
      capabilities: ["dbac.sales.read"],
    },
  ]) {
    const home = buildAnalyticsHomeModel(context);
    assert.deepEqual(home.brands, []);
    assert.deepEqual(home.counts, { all: 1, byBrand: {} });
    assert.equal(home.reports.length, 1);
    assert.equal(home.reports[0].entry.id, "dbac-sales");
    assert.equal(home.reports[0].targetBrand, null);
    assert.deepEqual(home.reports[0].brands, []);
    assert.equal(home.reports[0].independent, true);
  }
  const withoutProductGrant = buildAnalyticsHomeModel(
    v2({ dunn_brothers: ["daily-sales", "dbac-sales"] }),
  );
  assert.deepEqual(
    withoutProductGrant.reports.map((card) => card.entry.id),
    ["daily-sales"],
  );
  const mixed = buildAnalyticsHomeModel(
    v2({ rusty_taco: ["daily-sales"], dbac: ["dbac-sales"] }),
    "rusty_taco",
  );
  assert.deepEqual(mixed.counts, { all: 2, byBrand: { rusty_taco: 1 } });
  assert.equal(mixed.reports.length, 2);
});

test("corporate read grants are Reports despite legacy administrative metadata", () => {
  const home = buildAnalyticsHomeModel(
    v2({
      rusty_taco: [
        "ezcater-overview",
        "cogs-items",
        "daily-reports",
        "export-data",
      ],
    }),
  );
  assert.equal(home.reports.length, 3);
  assert.ok(!home.reports.some((card) => card.entry.id === "daily-reports"));
  assert.deepEqual(home.adminTools, []);
  assert.ok(home.reports.every((card) => !card.isAdminTool));
  assert.ok(
    home.reports.find((card) => card.entry.id === "cogs-items")?.isBeta,
  );
  const admin = v2({ rusty_taco: ["ezcater-connection", "export-data"] });
  admin.access!.canManagePlatform = true;
  assert.deepEqual(
    buildAnalyticsHomeModel(admin).adminTools.map((card) => card.entry.id),
    ["ezcater-connection", "export-data"],
  );
});

test("Daily Reports appears once in Admin tools and never in Reports for any brand", () => {
  const brands = ["rusty_taco", "dunn_brothers", "mooyah"] as const;
  const admin = v2(
    Object.fromEntries(
      brands.map((brand) => [brand, ["daily-sales", "daily-reports"]]),
    ),
    {
      capabilities: [
        "rusty.plum.admin",
        "dunn.plum.admin",
        "mooyah.plum.admin",
      ],
    },
  );
  // Platform authority is independent of the old viewer role.
  admin.access!.canManagePlatform = true;
  for (const filter of ["all", ...brands] as const) {
    const home = buildAnalyticsHomeModel(admin, filter);
    assert.deepEqual(
      home.reports.map((card) => card.entry.id),
      ["daily-sales"],
    );
    assert.deepEqual(
      home.adminTools.map((card) => card.entry.id),
      ["daily-reports"],
    );
    assert.deepEqual(home.adminTools[0].brands, brands);
    assert.equal(
      home.adminTools[0].targetBrand,
      filter === "all" ? "rusty_taco" : filter,
    );
  }
  // Losing platform access must hide the module even with stale grants.
  admin.access!.canManagePlatform = false;
  for (const filter of ["all", ...brands] as const) {
    const home = buildAnalyticsHomeModel(admin, filter);
    assert.deepEqual(
      home.reports.map((card) => card.entry.id),
      ["daily-sales"],
    );
    assert.deepEqual(home.adminTools, []);
    assert.equal(home.counts.all, 1);
  }
});

test("legacy capabilities and strict brand availability still filter cards", () => {
  const context: ModuleAccessContext = {
    role: "viewer",
    accessibleBrands: ["rusty_taco"],
    capabilities: ["analytics.read"],
    releaseChannel: "production",
  };
  const home = buildAnalyticsHomeModel(context);
  assert.equal(home.adminTools.length, 0);
  assert.equal(home.development.length, 0);
  assert.ok(home.reports.some((card) => card.entry.id === "daily-sales"));
  assert.ok(!home.reports.some((card) => card.entry.id === "cogs-items"));
  assert.ok(!home.reports.some((card) => card.entry.id === "item-sales"));
  assert.ok(!home.reports.some((card) => card.entry.id === "dbac-sales"));
  assert.equal(buildAnalyticsHomeModel(context, "dunn_brothers").filter, "all");
});

test("development previews require platform admin and never inflate live totals", () => {
  const context = v2({ rusty_taco: ["annual-sales", "daily-sales"] });
  assert.equal(buildAnalyticsHomeModel(context).development.length, 0);
  context.role = "admin"; // A legacy role is not v2 platform authority.
  assert.equal(buildAnalyticsHomeModel(context).development.length, 0);
  context.access!.canManagePlatform = true;
  const admin = buildAnalyticsHomeModel(context);
  assert.deepEqual(
    admin.development.map((card) => card.entry.id),
    ["annual-sales"],
  );
  assert.deepEqual(admin.counts, { all: 1, byBrand: { rusty_taco: 1 } });
  assert.equal(admin.development[0].isDevelopment, true);
});

test("per-brand readiness splits development from live targets and preserves exact URLs", () => {
  const entry: AnalyticsEntry = {
    id: "mixed-stage-report",
    title: "Report",
    href: "/app/analytics/report",
    hrefByBrand: {
      rusty_taco: "/app/analytics/report/rusty?mode=preview",
      dunn_brothers: "/app/analytics/report/dunn?mode=live",
    },
    brandAvailability: {
      rusty_taco: "development",
      dunn_brothers: "ready",
      mooyah: "unavailable",
    },
  };
  const context: ModuleAccessContext = {
    role: "admin",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    selectedBrand: "rusty_taco",
    capabilities: [],
    releaseChannel: "staging",
  };
  const home = buildAnalyticsHomeModel(context, "all", [entry]);
  assert.deepEqual(home.reports[0].brands, ["dunn_brothers"]);
  assert.equal(home.reports[0].targetBrand, "dunn_brothers");
  assert.equal(home.reports[0].href, entry.hrefByBrand?.dunn_brothers);
  assert.deepEqual(home.development[0].brands, ["rusty_taco"]);
  assert.equal(home.development[0].href, entry.hrefByBrand?.rusty_taco);
  assert.deepEqual(home.counts, {
    all: 1,
    byBrand: { rusty_taco: 0, dunn_brothers: 1 },
  });
  const rusty = buildAnalyticsHomeModel(context, "rusty_taco", [entry]);
  assert.equal(rusty.reports.length, 0);
  assert.equal(rusty.development.length, 1);
});

test("beta remains a live card, while hidden modules and unsupported brands stay absent", () => {
  const context = v2({
    rusty_taco: ["leaderboard", "data-validation"],
    dunn_brothers: ["item-sales"],
    invented_brand: ["daily-sales"],
  });
  const home = buildAnalyticsHomeModel(context);
  assert.deepEqual(home.brands, ["rusty_taco", "dunn_brothers"]);
  assert.equal(home.development.length, 0);
  assert.equal(home.counts.all, 2);
  assert.ok(home.adminTools[0].isBeta);
  assert.ok(home.reports[0].isBeta);
  assert.equal(home.adminTools[0].entry.id, "leaderboard");
  assert.equal(home.reports[0].entry.id, "item-sales");
});

test("empty v2 grants never revive legacy admin cards or stale brand preferences", () => {
  const emptyGrants: Record<string, string[]>[] = [{}, { rusty_taco: [] }];
  for (const effectiveModulesByBrand of emptyGrants) {
    const context = v2(effectiveModulesByBrand, {
      role: "admin",
      accessibleBrands: ["rusty_taco", "dunn_brothers"],
      capabilities: [
        "analytics.read",
        "features.preview",
        "dbac.sales.read",
        "dbac.sales.manage",
        "data_validation.admin",
        "rusty.plum.admin",
        "dunn.plum.admin",
      ],
      selectedBrand: "rusty_taco",
    });
    // Even an administrative display flag cannot invent module grants.
    context.access!.canManagePlatform = true;
    for (const filter of ["all", "rusty_taco", "dunn_brothers"] as const) {
      const home = buildAnalyticsHomeModel(context, filter);
      assert.deepEqual(home.brands, []);
      assert.deepEqual(home.reports, []);
      assert.deepEqual(home.adminTools, []);
      assert.deepEqual(home.development, []);
      assert.deepEqual(home.counts, { all: 0, byBrand: {} });
    }
  }
});

test("successive target accounts show zero Rusty reports and exactly four granted Dunn reports", () => {
  const staleLegacy = {
    role: "admin",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: [
      "analytics.read",
      "features.preview",
      "dbac.sales.read",
      "data_validation.admin",
    ],
    selectedBrand: "rusty_taco",
  };
  // A previous actor's model must not seed the next target's navigation.
  assert.ok(
    buildAnalyticsHomeModel(
      v2(
        {
          rusty_taco: [
            "daily-sales",
            "weekly-sales",
            "royalty",
            "ezcater-connection",
          ],
        },
        staleLegacy,
      ),
    ).counts.all > 0,
  );
  const rustyTarget = buildAnalyticsHomeModel(
    v2({ rusty_taco: [] }, staleLegacy),
  );
  assert.equal(rustyTarget.counts.all, 0);
  assert.deepEqual(rustyTarget.reports, []);
  assert.deepEqual(rustyTarget.adminTools, []);

  const dunnModules = [
    "daily-sales",
    "weekly-sales",
    "hourly-sales",
    "dunn-hot-cold-analysis",
  ];
  const dunnTarget = buildAnalyticsHomeModel(
    v2({ rusty_taco: [], dunn_brothers: dunnModules }, staleLegacy),
  );
  assert.deepEqual(
    dunnTarget.reports.map((card) => card.entry.id).sort(),
    [...dunnModules].sort(),
  );
  assert.deepEqual(dunnTarget.brands, ["dunn_brothers"]);
  assert.deepEqual(dunnTarget.counts, {
    all: 4,
    byBrand: { dunn_brothers: 4 },
  });
  assert.ok(
    dunnTarget.reports.every(
      (card) =>
        card.targetBrand === "dunn_brothers" &&
        card.brands.length === 1 &&
        card.brands[0] === "dunn_brothers",
    ),
  );
  assert.deepEqual(dunnTarget.adminTools, []);
  assert.deepEqual(dunnTarget.development, []);
});

test("a late administrator bootstrap cannot replace the switched target’s empty v2 grants", async (t) => {
  const originalWindow = globalThis.window;
  function storage() {
    const values = new Map<string, string>();
    return {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
  }
  globalThis.window = {
    sessionStorage: storage(),
    localStorage: storage(),
    location: { origin: "https://dashboard.example.invalid" },
    dispatchEvent: () => true,
  } as unknown as Window & typeof globalThis;
  const target = {
    id: 42,
    email: "viewer@example.invalid",
    role: "admin",
    accessibleBrands: ["rusty_taco"],
    capabilities: ["analytics.read", "dbac.sales.read"],
    access: v2({}).access,
    impersonation: {
      active: true,
      mode: "full",
      targetUserId: 42,
      actor: { id: 1, email: "actor@example.invalid", displayName: "Actor" },
    },
  };
  let releaseActor!: (value: unknown) => void;
  let parsingActor!: () => void;
  const actorParsing = new Promise<void>((resolve) => {
    parsingActor = resolve;
  });
  const actorPayload = new Promise<unknown>((resolve) => {
    releaseActor = resolve;
  });
  const actorResponse = Response.json({ user: { id: 1 } });
  t.mock.method(
    actorResponse,
    "clone",
    () =>
      ({
        json: () => {
          parsingActor();
          return actorPayload;
        },
      }) as Response,
  );
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1 ? actorResponse : Response.json({ user: target }),
  );
  try {
    storeActAsUser(null);
    const actorRequest = accessFetch("/api/auth/me");
    await actorParsing;
    storeActAsUser(42);
    const targetResponse = await accessFetch("/api/auth/me");
    const body = (await targetResponse.json()).user;
    const access = parseAccessView(body.access);
    assert.equal(access?.version, 2);
    assert.deepEqual(access?.effectiveModulesByBrand, {});
    assert.equal(buildAnalyticsHomeModel({ ...body, access }).counts.all, 0);
    assert.equal(currentAccountAuthority()?.email, target.email);
    releaseActor({
      user: {
        id: 1,
        email: "actor@example.invalid",
        role: "admin",
        access: v2({ rusty_taco: ["daily-sales", "royalty"] }).access,
      },
    });
    await assert.rejects(actorRequest, { name: "AbortError" });
    assert.equal(currentAccountAuthority()?.email, target.email);
    assert.equal(currentAccountAuthority()?.impersonation?.targetUserId, 42);
  } finally {
    globalThis.window = originalWindow;
  }
});

test("Plum appears once in Admin tools for the operator's authorized brands", () => {
  const id = "plum-ingestion-settings";
  const operator = v2({
    rusty_taco: [id],
    dunn_brothers: ["daily-sales"],
    mooyah: [id],
  });
  for (const filter of ["all", "rusty_taco", "mooyah"] as const) {
    const home = buildAnalyticsHomeModel(operator, filter);
    assert.deepEqual(
      home.adminTools.map((card) => card.entry.id),
      [id],
    );
    assert.deepEqual(home.adminTools[0].brands, ["rusty_taco", "mooyah"]);
    assert.ok(home.reports.every((card) => card.entry.id !== id));
  }
  assert.deepEqual(
    buildAnalyticsHomeModel(operator, "dunn_brothers").adminTools,
    [],
  );
  assert.deepEqual(
    buildAnalyticsHomeModel(v2({ mooyah: ["daily-sales"] })).adminTools,
    [],
  );
  const bootstrap = buildAnalyticsHomeModel({
    accessibleBrands: [],
    capabilities: ["mooyah.plum.admin"],
    releaseChannel: "production",
  });
  assert.deepEqual(
    bootstrap.adminTools.map((card) => [card.entry.id, card.brands]),
    [[id, ["mooyah"]]],
  );
});
