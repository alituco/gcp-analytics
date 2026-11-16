import assert from "node:assert/strict";
import test from "node:test";
import type { AnalyticsEntry } from "@/src/config/analyticsRegistry";
import type { AccessView } from "@/src/lib/access/client";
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
    v2({ rusty_taco: ["ezcater-overview", "cogs-items", "daily-reports"] }),
  );
  assert.equal(home.reports.length, 3);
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
    brandAvailability: { rusty_taco: "development", dunn_brothers: "ready" },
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
