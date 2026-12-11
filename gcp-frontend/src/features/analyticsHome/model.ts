import { plumIngestionBrands } from "@/src/features/plumIngestionSettings/api/types";
import {
  ANALYTICS_REGISTRY,
  type AnalyticsEntry,
  type AnalyticsModuleStage,
} from "@/src/config/analyticsRegistry";
import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import {
  getAnalyticsModuleAccess,
  getAnalyticsModuleHref,
  type ModuleAccessContext,
} from "@/src/lib/auth/moduleAccess";

export type AnalyticsHomeFilter = "all" | AnalyticsBrand;

export type AnalyticsHomeCard = {
  entry: AnalyticsEntry;
  /** Only authorized brands in this card's live or development stage group. */
  brands: AnalyticsBrand[];
  stages: Partial<Record<AnalyticsBrand, AnalyticsModuleStage>>;
  /** Persist this preference when following href; independent products use null. */
  targetBrand: AnalyticsBrand | null;
  href: string;
  isBeta: boolean;
  isDevelopment: boolean;
  isAdminTool: boolean;
  independent: boolean;
};

export type AnalyticsHomeModel = {
  brands: AnalyticsBrand[];
  filter: AnalyticsHomeFilter;
  reports: AnalyticsHomeCard[];
  adminTools: AnalyticsHomeCard[];
  development: AnalyticsHomeCard[];
  /** Unique live tools, excluding development; brand totals exclude DBAC. */
  counts: {
    all: number;
    byBrand: Partial<Record<AnalyticsBrand, number>>;
  };
};

// Access v2 explicitly supports read-only corporate grants for these modules.
// Their legacy registry placement is not an administrative restriction in v2.
const V2_REPORTS_WITH_LEGACY_ADMIN_METADATA = new Set([
  "ezcater-overview",
  "cogs-items",
  "daily-reports",
]);

function isAdminTool(
  entry: AnalyticsEntry,
  context: ModuleAccessContext,
): boolean {
  if (entry.accessScope === "capability") return false;
  if (context.access?.version === 2) {
    if (V2_REPORTS_WITH_LEGACY_ADMIN_METADATA.has(entry.id)) return false;
    if (entry.id === "export-data") return context.access.canManagePlatform;
    if (entry.id === "leaderboard") return true;
  }
  return Boolean(
    entry.adminOnly ||
    entry.category === "plum_admin" ||
    entry.category === "admin",
  );
}

/**
 * Presentation only: all grants come from the same module access check as the
 * routes. Each brand is checked explicitly so an All brands view is a union,
 * never a fallback from the currently selected brand.
 */
export function buildAnalyticsHomeModel(
  context: ModuleAccessContext,
  requestedFilter: AnalyticsHomeFilter = "all",
  registry: readonly AnalyticsEntry[] = ANALYTICS_REGISTRY,
): AnalyticsHomeModel {
  const candidates = Array.from(
    new Set([
      ...context.accessibleBrands,
      ...(context.access ? [] : plumIngestionBrands(context.capabilities)),
      ...Object.keys(context.access?.effectiveModulesByBrand ?? {}),
    ]),
  ).filter(isAnalyticsBrand);
  const canPreviewDevelopment = context.access
    ? context.access.canManagePlatform
    : context.role === "admin";
  const cards: AnalyticsHomeCard[] = [];

  for (const entry of registry) {
    if (entry.showOnHome === false) continue;

    if (entry.accessScope === "capability") {
      const access = getAnalyticsModuleAccess(entry, context);
      // DBAC access must be independent. A restaurant grant must not turn into
      // a product grant or make the product appear to support that restaurant.
      if (!access.allowed || access.activeBrand !== null) continue;
      cards.push({
        entry,
        brands: [],
        stages: {},
        targetBrand: null,
        href: entry.href,
        isBeta: Boolean(entry.beta),
        isDevelopment: false,
        isAdminTool: false,
        independent: true,
      });
      continue;
    }

    const permitted = candidates.filter(
      (brand) =>
        entry.brandAvailability[brand] !== "unavailable" &&
        getAnalyticsModuleAccess(entry, { ...context, brandOverride: brand })
          .allowed,
    );
    for (const isDevelopment of [false, true]) {
      if (isDevelopment && !canPreviewDevelopment) continue;
      const brands = permitted.filter(
        (brand) =>
          (entry.brandAvailability[brand] === "development") === isDevelopment,
      );
      if (brands.length === 0) continue;
      const preferred = context.selectedBrand;
      const targetBrand =
        preferred && isAnalyticsBrand(preferred) && brands.includes(preferred)
          ? preferred
          : brands[0];
      cards.push({
        entry,
        brands,
        stages: Object.fromEntries(
          brands.map((brand) => [brand, entry.brandAvailability[brand]]),
        ),
        targetBrand,
        href: getAnalyticsModuleHref(entry, targetBrand),
        isBeta:
          Boolean(entry.beta) ||
          entry.brandAvailability[targetBrand] === "beta",
        isDevelopment,
        isAdminTool: isAdminTool(entry, context),
        independent: false,
      });
    }
  }

  const brands = candidates.filter((brand) =>
    cards.some((card) => card.brands.includes(brand)),
  );
  const filter =
    requestedFilter === "all" || brands.includes(requestedFilter)
      ? requestedFilter
      : "all";
  const live = cards.filter((card) => !card.isDevelopment);
  const counts: AnalyticsHomeModel["counts"] = {
    all: live.length,
    byBrand: Object.fromEntries(
      brands.map((brand) => [
        brand,
        live.filter((card) => card.brands.includes(brand)).length,
      ]),
    ),
  };
  const visible = cards
    .filter(
      (card) =>
        filter === "all" || card.independent || card.brands.includes(filter),
    )
    .map((card) => {
      if (filter === "all" || card.independent) return card;
      return {
        ...card,
        targetBrand: filter,
        href: getAnalyticsModuleHref(card.entry, filter),
        isBeta: Boolean(card.entry.beta) || card.stages[filter] === "beta",
      };
    });

  return {
    brands,
    filter,
    reports: visible.filter((card) => !card.isDevelopment && !card.isAdminTool),
    adminTools: visible.filter(
      (card) => !card.isDevelopment && card.isAdminTool,
    ),
    development: visible.filter((card) => card.isDevelopment),
    counts,
  };
}
