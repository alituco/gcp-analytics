import {
  getAnalyticsModule,
  type AnalyticsEntry,
  type AnalyticsModuleId,
  type AnalyticsModuleStage,
} from "@/src/config/analyticsRegistry";
import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { plumIngestionBrands } from "@/src/features/plumIngestionSettings/api/types";
import type { AccessView } from "@/src/lib/access/client";

export type ReleaseChannel = "development" | "staging" | "production";

export type ModuleAccessContext = {
  role?: string;
  accessProfile?: string;
  accessibleBrands: readonly string[];
  capabilities: readonly string[];
  selectedBrand?: string | null;
  releaseChannel?: ReleaseChannel;
  brandOverride?: AnalyticsBrand;
  access?: AccessView;
};

export type AnalyticsModuleAccess = {
  allowed: boolean;
  activeBrand: AnalyticsBrand | null;
  availableBrands: AnalyticsBrand[];
  href: string;
  reason:
    | "allowed"
    | "brand_unavailable"
    | "capability_missing"
    | "release_channel"
    | "access_profile";
};

export const EMPTY_MODULE_ACCESS_CONTEXT: ModuleAccessContext = {
  accessibleBrands: [],
  capabilities: [],
  selectedBrand: null,
};

export const LOCAL_PREVIEW_ACCESS_CONTEXT: ModuleAccessContext = {
  role: "admin",
  accessibleBrands: ["rusty_taco", "dunn_brothers"],
  capabilities: [
    "analytics.read",
    "dbac.sales.read",
    "dbac.sales.manage",
    "data_validation.admin",
    "dunn.lto.export",
    "dunn.lto.manage",
    "dunn.plum.admin",
    "features.preview",
    "mooyah.plum.admin",
    "rusty.plum.admin",
    "store_profiles.tags.edit",
    "store_profiles.edit",
  ],
  selectedBrand: "rusty_taco",
  releaseChannel: "development",
};

// Only the active platform authority may use Daily Reports. Legacy roles
// and stored corporate grants can outlive their reporting permissions.
export function dailyReportBrands(
  context: Pick<ModuleAccessContext, "access" | "capabilities"> | null,
): AnalyticsBrand[] {
  if (!context) return [];
  const access = context.access;
  if (
    access?.version !== 2 ||
    !access.canManagePlatform ||
    (access.selectedContext !== "account" &&
      access.selectedContext !== "platform")
  )
    return [];
  // MOOYAH has a store checklist instead of store-scoped PDF reports.
  return plumIngestionBrands(context.capabilities).filter(
    (brand) =>
      brand === "mooyah" ||
      access.effectiveModulesByBrand[brand]?.includes("daily-reports"),
  );
}

export function isDbacReportingProfile(
  context: Pick<ModuleAccessContext, "role" | "accessProfile">,
): boolean {
  return context.role !== "admin" && context.accessProfile === "dbac_reporting";
}

export const DBAC_REPORTING_MODULE_IDS: readonly AnalyticsModuleId[] = [
  "daily-sales",
  "weekly-sales",
  "hourly-sales",
  "dbac-sales",
];

export function resolveReleaseChannel(
  configured = process.env.NEXT_PUBLIC_RELEASE_CHANNEL,
  nodeEnv = process.env.NODE_ENV,
): ReleaseChannel {
  const normalized = String(configured ?? "")
    .trim()
    .toLowerCase();
  if (
    normalized === "development" ||
    normalized === "staging" ||
    normalized === "production"
  ) {
    return normalized;
  }
  return nodeEnv === "production" ? "production" : "development";
}

export function isModuleStageVisible(
  stage: AnalyticsModuleStage,
  releaseChannel: ReleaseChannel,
  hasPreviewCapability: boolean,
): boolean {
  if (stage === "ready") return true;
  if (stage === "unavailable") return false;
  if (stage === "development") return releaseChannel !== "production";
  return releaseChannel !== "production" || hasPreviewCapability;
}

function hasRequiredCapabilities(
  entry: AnalyticsEntry,
  capabilities: readonly string[],
): boolean {
  if (
    entry.requiredCapability &&
    !capabilities.includes(entry.requiredCapability)
  ) {
    return false;
  }
  return !(
    entry.requiredAnyCapabilities &&
    entry.requiredAnyCapabilities.length > 0 &&
    !entry.requiredAnyCapabilities.some((capability) =>
      capabilities.includes(capability),
    )
  );
}

export function getModuleAvailableBrands(
  entry: AnalyticsEntry,
  context: ModuleAccessContext,
): AnalyticsBrand[] {
  if (entry.id === "daily-reports") return dailyReportBrands(context);
  const releaseChannel = context.releaseChannel ?? resolveReleaseChannel();
  const hasPreviewCapability =
    context.capabilities.includes("features.preview");

  const brands =
    entry.id === "plum-ingestion-settings"
      ? plumIngestionBrands(context.capabilities)
      : context.accessibleBrands;
  return (
    brands
      .filter(isAnalyticsBrand)
      // The MOOYAH report routes require a store- and date-scoped V2 account.
      .filter(
        (brand) =>
          brand !== "mooyah" ||
          context.access?.version === 2 ||
          !["daily-sales", "weekly-sales", "hourly-sales"].includes(entry.id),
      )
      .filter((brand) => {
        const required = entry.requiredCapabilityByBrand?.[brand];
        return !required || context.capabilities.includes(required);
      })
      .filter(
        (brand) =>
          !isDbacReportingProfile(context) || brand === "dunn_brothers",
      )
      .filter((brand) =>
        isModuleStageVisible(
          entry.brandAvailability[brand],
          releaseChannel,
          hasPreviewCapability,
        ),
      )
  );
}

export function resolveActiveAnalyticsBrand(
  accessibleBrands: readonly string[],
  selectedBrand?: string | null,
): AnalyticsBrand | null {
  const normalizedBrands = accessibleBrands.filter(isAnalyticsBrand);
  if (
    selectedBrand &&
    isAnalyticsBrand(selectedBrand) &&
    normalizedBrands.includes(selectedBrand)
  ) {
    return selectedBrand;
  }
  return normalizedBrands[0] ?? null;
}

export function getAnalyticsModuleHref(
  entry: AnalyticsEntry,
  brand: AnalyticsBrand | null,
): string {
  if (brand && entry.hrefByBrand?.[brand]) {
    return entry.hrefByBrand[brand] as string;
  }
  return entry.href;
}

export function getAnalyticsModuleAccess(
  entryOrId: AnalyticsEntry | AnalyticsModuleId,
  context: ModuleAccessContext,
): AnalyticsModuleAccess {
  const entry =
    typeof entryOrId === "string" ? getAnalyticsModule(entryOrId) : entryOrId;
  const preferredBrand =
    context.brandOverride ??
    resolveActiveAnalyticsBrand(
      context.accessibleBrands,
      context.selectedBrand,
    );
  const preferredHref = getAnalyticsModuleHref(entry, preferredBrand);

  if (context.access?.version === 2) {
    if (entry.id === "itrade-imports") {
      const allowed =
        context.access.canManagePlatform &&
        context.capabilities.includes("itrade.import");
      return {
        allowed,
        activeBrand: null,
        availableBrands: [],
        href: entry.href,
        reason: allowed ? "allowed" : "capability_missing",
      };
    }
    const availableBrands =
      entry.id === "daily-reports"
        ? dailyReportBrands(context)
        : Object.entries(context.access.effectiveModulesByBrand)
            .filter(
              ([brand, modules]) =>
                isAnalyticsBrand(brand) &&
                modules.includes(entry.id) &&
                !(brand === "mooyah" && entry.id === "reciprofity-recipes"),
            )
            .map(([brand]) => brand as AnalyticsBrand);
    if (
      entry.id === "reciprofity-recipes" &&
      // Admins can use the catalog even before a store is available.
      // Other accounts need the effective MOOYAH grant, independent of Dunn.
      (context.access.canManagePlatform ||
        context.access.effectiveModulesByBrand.mooyah?.includes(entry.id)) &&
      context.capabilities.includes("mooyah.recipes.manage") &&
      context.accessibleBrands.includes("mooyah")
    ) {
      availableBrands.push("mooyah");
    }
    const productAllowed =
      entry.id === "dbac-sales" &&
      Boolean(context.access.effectiveModulesByBrand.dbac?.includes(entry.id));
    const activeBrand =
      context.brandOverride ??
      ([
        "daily-sales",
        "weekly-sales",
        "hourly-sales",
        "reciprofity-recipes",
        "daily-reports",
        "plum-ingestion-settings",
      ].includes(entry.id) &&
      !availableBrands.includes(preferredBrand as AnalyticsBrand)
        ? (availableBrands[0] ?? null)
        : (preferredBrand ?? availableBrands[0] ?? null));
    const allowed =
      productAllowed ||
      (activeBrand !== null && availableBrands.includes(activeBrand));
    return {
      allowed,
      activeBrand: productAllowed ? null : activeBrand,
      availableBrands,
      href: getAnalyticsModuleHref(entry, activeBrand),
      reason: allowed ? "allowed" : "capability_missing",
    };
  }

  if (
    (entry.adminOnly && context.role !== "admin") ||
    !hasRequiredCapabilities(entry, context.capabilities)
  ) {
    return {
      allowed: false,
      activeBrand: preferredBrand,
      availableBrands: [],
      href: preferredHref,
      reason: "capability_missing",
    };
  }

  if (
    isDbacReportingProfile(context) &&
    !DBAC_REPORTING_MODULE_IDS.includes(entry.id as AnalyticsModuleId)
  ) {
    return {
      allowed: false,
      activeBrand: preferredBrand,
      availableBrands: [],
      href: preferredHref,
      reason: "access_profile",
    };
  }

  // Explicit DBAC permissions authorize this module independently of restaurant
  // brand/store access. Never add a restaurant brand just to show Shopify sales.
  if (entry.accessScope === "capability") {
    return {
      allowed: true,
      activeBrand: null,
      availableBrands: [],
      href: entry.href,
      reason: "allowed",
    };
  }

  const availableBrands = getModuleAvailableBrands(entry, context);

  // A route-level brand override is an authorization constraint. The globally
  // selected brand is only a preference, so navigation can fall back to another
  // authorized brand that supports the module.
  if (context.brandOverride) {
    if (
      !availableBrands.includes(context.brandOverride) &&
      !context.accessibleBrands.includes(context.brandOverride)
    ) {
      return {
        allowed: false,
        activeBrand: context.brandOverride,
        availableBrands,
        href: preferredHref,
        reason: "brand_unavailable",
      };
    }

    if (!availableBrands.includes(context.brandOverride)) {
      const stage = entry.brandAvailability[context.brandOverride];
      return {
        allowed: false,
        activeBrand: context.brandOverride,
        availableBrands,
        href: preferredHref,
        reason:
          stage === "unavailable" ? "brand_unavailable" : "release_channel",
      };
    }

    return {
      allowed: true,
      activeBrand: context.brandOverride,
      availableBrands,
      href: preferredHref,
      reason: "allowed",
    };
  }

  const activeBrand =
    preferredBrand && availableBrands.includes(preferredBrand)
      ? preferredBrand
      : (availableBrands[0] ?? preferredBrand);
  const href = getAnalyticsModuleHref(entry, activeBrand);

  if (availableBrands.length === 0) {
    const hasSupportedAccessibleBrand = context.accessibleBrands
      .filter(isAnalyticsBrand)
      .some((brand) => entry.brandAvailability[brand] !== "unavailable");

    return {
      allowed: false,
      activeBrand,
      availableBrands,
      href,
      reason: hasSupportedAccessibleBrand
        ? "release_channel"
        : "brand_unavailable",
    };
  }

  return {
    allowed: true,
    activeBrand,
    availableBrands,
    href,
    reason: "allowed",
  };
}
