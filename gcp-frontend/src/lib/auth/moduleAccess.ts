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
  accessibleBrands: readonly string[];
  capabilities: readonly string[];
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
  accessibleBrands: ["rusty_taco", "dunn_brothers"],
  capabilities: [
    "analytics.read",
    "data_validation.admin",
    "dunn.lto.export",
    "dunn.lto.manage",
    "dunn.plum.admin",
    "features.preview",
    "rusty.plum.admin",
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

export function getModuleAvailableBrands(
  entry: AnalyticsEntry,
  context: ModuleAccessContext,
): AnalyticsBrand[] {
  const releaseChannel = context.releaseChannel ?? resolveReleaseChannel();
  const hasPreviewCapability =
    context.capabilities.includes("features.preview");

  return context.accessibleBrands
    .filter(isAnalyticsBrand)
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
  const requestedBrand =
    context.brandOverride ??
    resolveActiveAnalyticsBrand(
      context.accessibleBrands,
      context.selectedBrand,
    );
  const href = getAnalyticsModuleHref(entry, requestedBrand);

  if (!hasRequiredCapabilities(entry, context.capabilities)) {
    return {
      allowed: false,
      activeBrand: requestedBrand,
      availableBrands: [],
      href,
      reason: "capability_missing",
    };
  }

  const availableBrands = getModuleAvailableBrands(entry, context);
  if (!requestedBrand || !context.accessibleBrands.includes(requestedBrand)) {
    return {
      allowed: false,
      activeBrand: requestedBrand,
      availableBrands,
      href,
      reason: "brand_unavailable",
    };
  }

  if (!availableBrands.includes(requestedBrand)) {
    const stage = entry.brandAvailability[requestedBrand];
    return {
      allowed: false,
      activeBrand: requestedBrand,
      availableBrands,
      href,
      reason: stage === "unavailable" ? "brand_unavailable" : "release_channel",
    };
  }

  return {
    allowed: true,
    activeBrand: requestedBrand,
    availableBrands,
    href,
    reason: "allowed",
  };
}
