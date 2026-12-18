import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";

// Central registry for analytics pages.
// Add a new analytic by:
// 1) creating a page under `pages/app/analytics/<slug>.tsx`
// 2) adding an entry here with an explicit stage for every supported brand
// 3) guarding the route with the same module id
// Production exposes stage `ready`; staging/development also expose stages
// `development` and `beta`. Stage `beta` requires `features.preview` in production.
// The separate `beta: true` flag groups modules under Beta Features; it does
// not grant or restrict access. Pair it with stage `ready` for a production
// beta, and use explicit capabilities/adminOnly for any audience restrictions.

export type AnalyticsModuleStage =
  | "ready"
  | "beta"
  | "development"
  | "unavailable";

export type AnalyticsBrandAvailability = Readonly<
  Record<AnalyticsBrand, AnalyticsModuleStage>
>;

export type AnalyticsCapability =
  | "analytics.read"
  | "dbac.sales.read"
  | "dbac.sales.manage"
  | "data_validation.admin"
  | "itrade.import"
  | "mooyah.recipes.manage"
  | "dunn.lto.export"
  | "dunn.lto.manage"
  | "dunn.plum.admin"
  | "features.preview"
  | "mooyah.plum.admin"
  | "rusty.plum.admin"
  | "store_profiles.tags.edit"
  | "store_profiles.edit";

export type AnalyticsEntry = {
  id: string;
  title: string;
  description?: string;
  href: string;
  hrefByBrand?: Partial<Record<AnalyticsBrand, string>>;
  status?: "ready" | "wip" | "coming_soon";
  category?: "analytics" | "plum_admin" | "admin" | "catering" | "intelligence";
  showOnHome?: boolean;
  adminOnly?: boolean;
  requiredCapabilityByBrand?: Partial<
    Record<AnalyticsBrand, AnalyticsCapability>
  >;
  beta?: boolean;
  accessScope?: "capability";
  brandAvailability: AnalyticsBrandAvailability;
  requiredCapability?: AnalyticsCapability;
  requiredAnyCapabilities?: readonly AnalyticsCapability[];
};

const BOTH_READY = {
  rusty_taco: "ready",
  dunn_brothers: "ready",
  mooyah: "unavailable",
} as const satisfies AnalyticsBrandAvailability;

const SALES_READY = { ...BOTH_READY, mooyah: "ready" } as const;

const RUSTY_READY = {
  rusty_taco: "ready",
  dunn_brothers: "unavailable",
  mooyah: "unavailable",
} as const satisfies AnalyticsBrandAvailability;

const RUSTY_DEVELOPMENT = {
  rusty_taco: "development",
  dunn_brothers: "unavailable",
  mooyah: "unavailable",
} as const satisfies AnalyticsBrandAvailability;

const DUNN_READY = {
  rusty_taco: "unavailable",
  dunn_brothers: "ready",
  mooyah: "unavailable",
} as const satisfies AnalyticsBrandAvailability;

const DUNN_DEVELOPMENT = {
  rusty_taco: "unavailable",
  dunn_brothers: "development",
  mooyah: "unavailable",
} as const satisfies AnalyticsBrandAvailability;

export const ANALYTICS_REGISTRY = [
  {
    id: "ezcater-connection",
    title: "ezCater Connection",
    description: "Manage connections, scrape schedules and payment imports",
    href: "/admin/ezcater-connection",
    status: "ready",
    category: "plum_admin",
    adminOnly: true,
    brandAvailability: BOTH_READY,
  },
  {
    id: "ezcater-overview",
    title: "ezCater Overview",
    description: "Catering sales, store earnings and fees",
    href: "/app/analytics/ezcater-overview",
    status: "ready",
    category: "admin",
    adminOnly: true,
    beta: true,
    brandAvailability: BOTH_READY,
    requiredCapability: "analytics.read",
  },
  {
    id: "daily-sales",
    title: "Daily Sales Dashboard",
    description: "System-wide daily performance metrics",
    href: "/app/analytics/daily-sales",
    status: "ready",
    category: "analytics",
    brandAvailability: SALES_READY,
  },
  {
    id: "weekly-sales",
    title: "Weekly Sales Tracker",
    description:
      "Multi-unit franchise performance, channel mix, and per-store weekly drill-down",
    href: "/app/analytics/weekly-sales",
    status: "ready",
    category: "analytics",
    brandAvailability: SALES_READY,
  },
  {
    id: "net-sales",
    title: "Net Sales",
    description:
      "This week vs same week last year — daily net sales trend with YoY comparison",
    href: "/app/analytics/net-sales",
    status: "wip",
    category: "analytics",
    brandAvailability: DUNN_DEVELOPMENT,
  },
  {
    id: "hourly-sales",
    title: "Hourly Sales",
    description: "Sales and traffic by hour of day, with day-of-week breakdown",
    href: "/app/analytics/hourly-sales",
    status: "ready",
    category: "analytics",
    brandAvailability: SALES_READY,
  },
  {
    id: "annual-sales",
    title: "Annual Sales",
    description:
      "Full-year sales, monthly trend, and store rankings with YoY comparison",
    href: "/app/analytics/annual-sales",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "export-data",
    title: "Export Data",
    description: "Brand-specific CSV exports for operational reporting",
    href: "/app/analytics/export-data",
    status: "ready",
    category: "analytics",
    brandAvailability: BOTH_READY,
    requiredCapability: "analytics.read",
  },
  {
    id: "item-sales",
    title: "Dunn Item Sales",
    description:
      "Save shared Dunn item groups and export daily quantities and sales by store",
    href: "/app/analytics/item-sales",
    status: "ready",
    category: "analytics",
    beta: true,
    brandAvailability: DUNN_READY,
    requiredCapability: "analytics.read",
  },
  {
    id: "reciprofity-recipes",
    title: "Recipe Viewer",
    description: "Browse recipes, prep recipes, and ingredients",
    href: "/app/analytics/reciprofity-recipes",
    hrefByBrand: {
      mooyah: "/app/analytics/reciprofity-recipes?brand=mooyah",
    },
    status: "ready",
    category: "analytics",
    brandAvailability: { ...DUNN_READY, mooyah: "ready" },
    requiredCapabilityByBrand: { mooyah: "mooyah.recipes.manage" },
    requiredCapability: "analytics.read",
  },
  {
    id: "dunn-historical-checks",
    title: "Dunn QU Checks",
    description:
      "Search Dunn Brothers QU checks and review receipt-level detail",
    href: "/app/analytics/dunn-historical-checks",
    status: "ready",
    category: "analytics",
    brandAvailability: DUNN_READY,
    requiredCapability: "analytics.read",
  },
  {
    id: "dunn-hot-cold-analysis",
    title: "Dunn Hot / Cold Analysis",
    description: "Weekly beverage temperature mix by item and store",
    href: "/app/analytics/dunn-hot-cold-analysis",
    status: "ready",
    category: "analytics",
    brandAvailability: DUNN_READY,
    requiredCapability: "analytics.read",
  },
  {
    id: "daily-reports",
    title: "Daily Reports",
    description: "Preview, send, and configure brand sales reports",
    href: "/app/analytics/daily-reports",
    hrefByBrand: { mooyah: "/app/analytics/daily-reports?brand=mooyah" },
    status: "ready",
    category: "plum_admin",
    adminOnly: true,
    brandAvailability: SALES_READY,
    requiredAnyCapabilities: [
      "rusty.plum.admin",
      "dunn.plum.admin",
      "mooyah.plum.admin",
    ],
  },
  {
    id: "dunn-lto-campaigns",
    title: "Dunn LTO Campaign Manager",
    description:
      "Build, review, publish, and audit Dunn Brothers LTO export campaigns",
    href: "/app/analytics/dunn-lto-campaigns",
    status: "ready",
    category: "plum_admin",
    brandAvailability: DUNN_READY,
    requiredCapability: "dunn.lto.manage",
  },
  {
    id: "rusty-plum-labor-report",
    title: "Plum Labor Report",
    description: "Daily labor and data quality by accessible Rusty stores",
    href: "/app/analytics/rusty-plum-labor-report",
    hrefByBrand: {
      rusty_taco: "/app/analytics/rusty-plum-labor-report",
    },
    status: "ready",
    category: "analytics",
    brandAvailability: RUSTY_READY,
  },
  {
    id: "plum-ingestion-settings",
    title: "Plum Ingestion Settings",
    description: "Configure ingestion schedule and review ingestion run status",
    href: "/app/analytics/plum-ingestion-settings",
    status: "ready",
    category: "plum_admin",
    brandAvailability: { ...BOTH_READY, mooyah: "ready" },
    requiredAnyCapabilities: [
      "rusty.plum.admin",
      "dunn.plum.admin",
      "mooyah.plum.admin",
    ],
  },
  {
    id: "franchisee-invoices",
    title: "Franchisee Invoice Admin",
    description:
      "Configure invoice recipients, store billing readiness, and royalty/ad-fund rate periods",
    href: "/app/analytics/franchisee-invoices",
    status: "ready",
    category: "plum_admin",
    brandAvailability: RUSTY_READY,
    requiredCapability: "rusty.plum.admin",
  },
  {
    id: "store-profiles",
    title: "Store Profiles",
    description: "View and edit store site information",
    href: "/app/analytics/store-profiles",
    status: "ready",
    category: "analytics",
    brandAvailability: BOTH_READY,
  },
  {
    id: "franchisee-score-card",
    title: "Franchisee Score Card",
    description: "Store performance vs brand-wide comp peers",
    href: "/app/analytics/franchisee-score-card",
    status: "ready",
    category: "analytics",
    brandAvailability: RUSTY_READY,
  },
  {
    id: "cogs-items",
    title: "COGS Item Pricing",
    description:
      "Store item pricing and food-cost comparison (Sales vs USFoods DB)",
    href: "/app/analytics/cogs-items",
    status: "ready",
    category: "admin",
    adminOnly: true,
    beta: true,
    brandAvailability: RUSTY_READY,
  },
  {
    id: "momos",
    title: "Guest Sentiment & Ops Scorecard",
    description:
      "Momos ratings leaderboard, star distribution, CSAT, reply rate, and NPS across all Rusty Taco locations",
    href: "/app/analytics/momos",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "ai-copilot",
    title: "AI Copilot",
    description: "Ask questions across sales, labor, invoices, and COGS",
    href: "/app/analytics/ai-copilot",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "franchisee",
    title: "Franchisee Dashboard",
    description: "Franchisee performance and store traffic insights",
    href: "/app/analytics/franchisee",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "dashboard-builder",
    title: "Dashboard Builder",
    description: "Build and customize analytics dashboards",
    href: "/app/analytics/dashboard-builder",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "leaderboard",
    title: "Store Leaderboard",
    description:
      "Full store rankings by net sales, YoY %, transactions, and avg check",
    href: "/app/analytics/leaderboard",
    status: "ready",
    category: "analytics",
    brandAvailability: {
      rusty_taco: "beta",
      dunn_brothers: "unavailable",
      mooyah: "unavailable",
    },
  },

  // ── Catering ────────────────────────────────────────────────────────────────
  {
    id: "catering",
    title: "Catering Dashboard",
    description:
      "EzCater + OLO order flow, fee breakdown, validation, and geocoded delivery map",
    href: "/app/analytics/catering",
    status: "wip",
    category: "catering",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "catering-loyalty",
    title: "Catering Loyalty & Customer DB",
    description: "Customer profiles, LTV, churn risk, and retention cohorts",
    href: "/app/analytics/catering-loyalty",
    status: "wip",
    category: "catering",
    brandAvailability: RUSTY_DEVELOPMENT,
  },

  // ── Store Analysis ───────────────────────────────────────────────────────────
  {
    id: "store-analysis",
    title: "Store Browser",
    description:
      "Browse all stores, search by name/location, click into a store's weekly dashboard",
    href: "/app/analytics/store-analysis",
    status: "wip",
    category: "analytics",
    brandAvailability: DUNN_DEVELOPMENT,
  },

  // ── Financials ───────────────────────────────────────────────────────────────
  {
    id: "royalty",
    title: "Royalty & Ad Fund",
    description:
      "Per-store royalty and ad fund obligations calculated from net sales, with YoY comparison",
    href: "/app/analytics/royalty",
    status: "ready",
    category: "analytics",
    brandAvailability: RUSTY_READY,
  },

  // ── OLO ──────────────────────────────────────────────────────────────────────
  {
    id: "olo",
    title: "OLO Order Analytics",
    description:
      "Daily order volume, channel mix (direct/DoorDash/Uber), delivery vs pickup, and per-store breakdown",
    href: "/app/analytics/olo",
    status: "wip",
    category: "analytics",
    brandAvailability: RUSTY_DEVELOPMENT,
  },

  // ── Site Intelligence ────────────────────────────────────────────────────────
  {
    id: "site-zeus",
    adminOnly: true,
    beta: true,
    title: "SiteZeus Site Analytics",
    description:
      "Location analytics from SiteZeus: Zeustimate AUV predictions, demographic heatmaps (Age 25–29), and traffic AADT by road",
    href: "/app/analytics/site-zeus",
    status: "ready",
    category: "intelligence",
    brandAvailability: RUSTY_READY,
  },

  // ── Intelligence ─────────────────────────────────────────────────────────────
  {
    id: "intelligence",
    title: "Intelligence & Decision Making",
    description:
      "AI anomaly detection, sales forecasts, and recommended actions",
    href: "/app/analytics/intelligence",
    status: "coming_soon",
    category: "intelligence",
    brandAvailability: RUSTY_DEVELOPMENT,
  },
  {
    id: "data-validation",
    title: "Data Validation",
    description: "Validate brand data pipelines and source reconciliation",
    href: "/admin/data-validation",
    hrefByBrand: {
      rusty_taco: "/admin/data-validation",
      dunn_brothers: "/admin/data-validation/dunn",
    },
    status: "ready",
    category: "admin",
    showOnHome: false,
    brandAvailability: BOTH_READY,
    requiredCapability: "data_validation.admin",
  },
  {
    id: "itrade-imports",
    title: "iTrade Imports",
    description: "Import MOOYAH purchasing data for recipe prices",
    href: "/admin/itrade-imports",
    status: "ready",
    category: "admin",
    showOnHome: false,
    accessScope: "capability",
    brandAvailability: {
      mooyah: "ready",
      rusty_taco: "unavailable",
      dunn_brothers: "unavailable",
    },
    requiredCapability: "itrade.import",
  },
  {
    id: "dbac-sales",
    title: "Shopify Sales",
    description: "Shopify sales, order sources and product comparisons",
    href: "/app/analytics/shopify-sales",
    status: "ready",
    category: "analytics",
    accessScope: "capability",
    brandAvailability: DUNN_READY,
    requiredAnyCapabilities: ["dbac.sales.read", "dbac.sales.manage"],
  },
] as const satisfies readonly AnalyticsEntry[];

export type AnalyticsModuleId = (typeof ANALYTICS_REGISTRY)[number]["id"];

const ANALYTICS_REGISTRY_BY_ID = new Map<string, AnalyticsEntry>(
  ANALYTICS_REGISTRY.map((entry) => [entry.id, entry]),
);

export function getAnalyticsModule(
  moduleId: AnalyticsModuleId,
): AnalyticsEntry {
  const entry = ANALYTICS_REGISTRY_BY_ID.get(moduleId);
  if (!entry) throw new Error(`Unknown analytics module: ${moduleId}`);
  return entry;
}
