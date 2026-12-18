import type { StaffAccessProfile } from "./types";

/** Readiness is a ceiling; franchisee brand settings and individual grants remain separate. All IDs match the UI registry. */
export type ModuleAction =
  | "read"
  | "export"
  | "tags.update"
  | "profile.update"
  | "catalog.search"
  | "recipes.manage"
  | "groups.create"
  | "groups.update"
  | "groups.archive"
  | "settings.update"
  | "run"
  | "send"
  | "refresh"
  | "campaigns.manage"
  | "mapping.update"
  | "costs.update"
  | "session.update"
  | "query";
export type DataScopeType =
  | "store_dates"
  | "stores"
  | "brand"
  | "product"
  | "none";
export type ModuleStage = "ready" | "beta" | "development" | "unavailable";
export type ModuleDefinition = Readonly<{
  actions: readonly ModuleAction[];
  dataScope: DataScopeType;
  dataScopeByBrand?: Readonly<Record<string, DataScopeType>>;
  franchiseeEligible: boolean;
  corporateEligible: boolean;
  // "selected" requires the corporate viewer's explicit brand assignment.
  corporateEligibleByBrand?: Readonly<Record<string, boolean | "selected">>;
  readiness: Readonly<Record<string, ModuleStage>>;
}>;
const BOTH = { rusty_taco: "ready", dunn_brothers: "ready" } as const;
const RUSTY = { rusty_taco: "ready" } as const;
const DUNN = { dunn_brothers: "ready" } as const;
const reading = (
  readiness: ModuleDefinition["readiness"],
  franchiseeEligible = false,
  dataScope: DataScopeType = "store_dates",
  writes: readonly ModuleAction[] = [],
): ModuleDefinition => ({
  actions: ["read", "export", ...writes],
  dataScope,
  franchiseeEligible,
  corporateEligible: true,
  readiness,
});
const administrative = (
  readiness: ModuleDefinition["readiness"],
  actions: readonly ModuleAction[],
  dataScope: DataScopeType = "store_dates",
): ModuleDefinition => ({
  actions,
  dataScope,
  franchiseeEligible: false,
  corporateEligible: false,
  readiness,
});

// Existing all-brand staff grants must not enroll users in MOOYAH sales.
const storeSales = {
  ...reading({ ...BOTH, mooyah: "ready" }, true),
  corporateEligibleByBrand: { mooyah: "selected" },
} as const;

export const ACCESS_MANIFEST = {
  "daily-sales": storeSales,
  "weekly-sales": storeSales,
  "hourly-sales": storeSales,
  "dunn-hot-cold-analysis": reading(DUNN, true, "store_dates", ["refresh"]),
  "store-profiles": reading(BOTH, false, "stores", [
    "tags.update",
    "profile.update",
  ]),
  "franchisee-score-card": reading(RUSTY),
  "rusty-plum-labor-report": reading(RUSTY),
  royalty: reading(RUSTY),
  "ezcater-overview": reading(BOTH),
  "reciprofity-recipes": {
    ...reading({ ...DUNN, mooyah: "ready" }, false, "brand", [
      "tags.update",
      "mapping.update",
      "recipes.manage",
    ]),
    corporateEligibleByBrand: { mooyah: "selected" },
  },
  "dunn-historical-checks": reading(DUNN),
  "item-sales": reading(DUNN, false, "store_dates", [
    "catalog.search",
    "groups.create",
    "groups.update",
    "groups.archive",
  ]),
  "cogs-items": reading(RUSTY, false, "store_dates", [
    "mapping.update",
    "costs.update",
    "run",
    "settings.update",
  ]),
  "daily-reports": administrative({ ...BOTH, mooyah: "ready" }, [
    "read",
    "export",
    "send",
    "run",
    "settings.update",
  ]),
  // Platform-only, including when an older staff profile still contains a grant.
  "site-zeus": administrative(RUSTY, ["read", "export"], "brand"),
  "ezcater-connection": administrative(
    BOTH,
    ["read", "run", "settings.update", "send"],
    "brand",
  ),
  "plum-ingestion-settings": {
    ...administrative({ ...BOTH, mooyah: "ready" }, [
      "read",
      "run",
      "settings.update",
    ]),
    // Live discovery can onboard MOOYAH before any restaurant exists in Analytics.
    dataScopeByBrand: { mooyah: "brand" },
  },
  "franchisee-invoices": administrative(RUSTY, [
    "read",
    "export",
    "run",
    "send",
    "settings.update",
  ]),
  "dunn-lto-campaigns": administrative(DUNN, [
    "read",
    "export",
    "campaigns.manage",
  ]),
  "data-validation": administrative(BOTH, ["read", "refresh"]),
  "dbac-sales": administrative(
    { dbac: "ready" },
    ["read", "export"],
    "product",
  ),
  "ai-copilot": administrative({ rusty_taco: "development" }, [
    "read",
    "query",
    "session.update",
  ]),
  franchisee: administrative({ rusty_taco: "development" }, ["read"]),
  "net-sales": administrative({ dunn_brothers: "development" }, ["read"]),
  "annual-sales": administrative({ rusty_taco: "development" }, ["read"]),
  // The export page inherits its access from the sales CSV it delivers.
  "export-data": administrative(BOTH, ["read", "export"]),
  momos: administrative({ rusty_taco: "development" }, ["read"]),
  "dashboard-builder": administrative({ rusty_taco: "development" }, ["read"]),
  leaderboard: administrative({ rusty_taco: "beta" }, ["read"]),
  catering: administrative({ rusty_taco: "development" }, ["read"]),
  "catering-loyalty": administrative({ rusty_taco: "development" }, ["read"]),
  "store-analysis": administrative({ dunn_brothers: "development" }, ["read"]),
  olo: administrative({ rusty_taco: "development" }, ["read"]),
  intelligence: administrative({ rusty_taco: "development" }, ["read"]),
} as const satisfies Record<string, ModuleDefinition>;

export type ModuleId = keyof typeof ACCESS_MANIFEST;
export type AccessManifest = Readonly<Record<string, ModuleDefinition>>;
export const FRANCHISEE_MODULE_IDS = Object.freeze(
  (Object.keys(ACCESS_MANIFEST) as ModuleId[]).filter(
    (id) => ACCESS_MANIFEST[id].franchiseeEligible,
  ),
);
export const CORPORATE_MODULE_IDS = Object.freeze(
  (Object.keys(ACCESS_MANIFEST) as ModuleId[]).filter(
    (id) => ACCESS_MANIFEST[id].corporateEligible,
  ),
);
/** Explicit preset rows, never wildcard authority for future modules. */
export const CORPORATE_REPORTING_GRANTS = Object.freeze(
  CORPORATE_MODULE_IDS.flatMap((moduleId) =>
    (["read", "export"] as const).map((action) =>
      Object.freeze({ moduleId, action }),
    ),
  ),
);
export function getModuleDefinition(
  moduleId: string,
  manifest: AccessManifest = ACCESS_MANIFEST,
  brandKey?: string,
  staff?: StaffAccessProfile,
): ModuleDefinition | null {
  if (!Object.hasOwn(manifest, moduleId)) return null;
  const definition = manifest[moduleId]!;
  if (!brandKey) return definition;
  const scopes = definition.dataScopeByBrand;
  const eligibility = definition.corporateEligibleByBrand;
  const rule =
    eligibility && Object.hasOwn(eligibility, brandKey)
      ? eligibility[brandKey]
      : definition.corporateEligible;
  return {
    ...definition,
    dataScope:
      scopes && Object.hasOwn(scopes, brandKey)
        ? scopes[brandKey]!
        : definition.dataScope,
    corporateEligible:
      rule === true ||
      (rule === "selected" &&
        staff?.profileKind === "corporate_viewer" &&
        staff.brandMode === "selected" &&
        staff.brandKeys.includes(brandKey)),
  };
}
