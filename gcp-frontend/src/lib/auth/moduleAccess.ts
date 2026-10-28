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

export type ReleaseChannel = "development" | "staging" | "production";

export type ModuleAccessContext = {
  role?: string;
  accessibleBrands: readonly string[];
  capabilities: readonly string[];
  recipeCatalogBrands?: readonly string[];
  selectedBrand?: string | null;
  releaseChannel?: ReleaseChannel;
  brandOverride?: AnalyticsBrand;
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
    | "release_channel";
};

export const EMPTY_MODULE_ACCESS_CONTEXT: ModuleAccessContext = {
  accessibleBrands: [],
  capabilities: [],
  selectedBrand: null,
};

export const LOCAL_PREVIEW_ACCESS_CONTEXT: ModuleAccessContext = {
  role: "admin",
  accessibleBrands: ["rusty_taco", "dunn_brothers", "mooyah"],
  capabilities: [
    "analytics.read",
    "data_validation.admin",
    "dunn.lto.export",
    "dunn.lto.manage",
    "dunn.plum.admin",
    "features.preview",
    "rusty.plum.admin",
    "store_profiles.tags.edit",
    "store_profiles.edit",
  ],
  selectedBrand: "rusty_taco",
  releaseChannel: "development",
};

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

function hasModuleBrandPermission(
  entry: AnalyticsEntry,
  brand: AnalyticsBrand,
  context: ModuleAccessContext,
): boolean {
  if (context.role === "admin") return true;
  if (entry.adminOnlyBrands?.includes(brand)) return false;
  if (entry.recipeCatalogGrantBrands?.includes(brand)) {
    return (
      context.role === "viewer" &&
      context.recipeCatalogBrands?.includes(brand) === true
    );
  }
  return true;
}

export function getModuleAvailableBrands(
  entry: AnalyticsEntry,
  context: ModuleAccessContext,
): AnalyticsBrand[] {
  const releaseChannel = context.releaseChannel ?? resolveReleaseChannel();
  const hasPreviewCapability =
    context.capabilities.includes("features.preview");

  return context.accessibleBrands
    .filter(isAnalyticsBrand)
    .filter((brand) => hasModuleBrandPermission(entry, brand, context))
    .filter((brand) =>
      isModuleStageVisible(
        entry.brandAvailability[brand],
        releaseChannel,
        hasPreviewCapability,
      ),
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

  if (
    ((entry.adminOnly || entry.beta) && context.role !== "admin") ||
    (preferredBrand !== null &&
      !hasModuleBrandPermission(entry, preferredBrand, context)) ||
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

  const availableBrands = getModuleAvailableBrands(entry, context);

  // A route-level brand override is an authorization constraint. The globally
  // selected brand is only a preference, so navigation can fall back to another
  // authorized brand that supports the module.
  if (context.brandOverride) {
    if (!context.accessibleBrands.includes(context.brandOverride)) {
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
