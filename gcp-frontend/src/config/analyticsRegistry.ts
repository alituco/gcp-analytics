// Central registry for analytics pages.
// Add a new analytic by:
// 1) creating a page under `pages/app/analytics/<slug>.tsx`
// 2) adding an entry here

export type AnalyticsEntry = {
  id: string;
  title: string;
  description?: string;
  href: string;
  status?: "ready" | "wip" | "coming_soon";
  category?: "analytics" | "plum_admin" | "catering" | "intelligence";
  requiredCapability?:
    | "analytics.read"
    | "data_validation.admin"
    | "dunn.plum.admin"
    | "rusty.plum.admin"
    | "store_profiles.edit";
  requiredBrand?: string;
};

export const ANALYTICS_REGISTRY: AnalyticsEntry[] = [
  {
    id: "daily-sales",
    title: "Daily Sales Dashboard",
    description: "System-wide daily performance metrics",
    href: "/app/analytics/daily-sales",
    status: "ready",
    category: "analytics",
  },
  {
    id: "weekly-sales",
    title: "Weekly Sales Tracker",
    description:
      "Multi-unit franchise performance, channel mix, and per-store weekly drill-down",
    href: "/app/analytics/weekly-sales",
    status: "ready",
    category: "analytics",
  },
  {
    id: "net-sales",
    title: "Net Sales",
    description:
      "This week vs same week last year — daily net sales trend with YoY comparison",
    href: "/app/analytics/net-sales",
    status: "ready",
    category: "analytics",
  },
  {
    id: "hourly-sales",
    title: "Hourly Sales",
    description: "Sales and traffic by hour of day, with day-of-week breakdown",
    href: "/app/analytics/hourly-sales",
    status: "ready",
    category: "analytics",
  },
  {
    id: "annual-sales",
    title: "Annual Sales",
    description:
      "Full-year sales, monthly trend, and store rankings with YoY comparison",
    href: "/app/analytics/annual-sales",
    status: "wip",
    category: "analytics",
  },
  {
    id: "export-data",
    title: "Export Data",
    description: "CSV exports for daily Plum sales and traffic by store",
    href: "/app/analytics/export-data",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "rusty-plum-daily-sales-report",
    title: "Rusty Plum Daily Sales Report",
    description: "Trigger Plum cookie refresh and show raw cookies JSON",
    href: "/app/analytics/rusty-plum-daily-sales-report",
    status: "ready",
    category: "plum_admin",
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
  },
  {
    id: "dunn-daily-reports",
    title: "Dunn Brothers Daily Reports",
    description: "Configure and deliver Dunn sales and traffic reports",
    href: "/app/analytics/dunn-daily-reports",
    status: "ready",
    category: "plum_admin",
    requiredCapability: "dunn.plum.admin",
    requiredBrand: "dunn_brothers",
  },
  {
    id: "rusty-plum-labor-report",
    title: "Rusty Plum Labor Report",
    description: "Daily labor by accessible Rusty stores",
    href: "/app/analytics/rusty-plum-labor-report",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "plum-ingestion-settings",
    title: "Plum Ingestion Settings",
    description: "Configure ingestion schedule and review ingestion run status",
    href: "/app/analytics/plum-ingestion-settings",
    status: "ready",
    category: "plum_admin",
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
  },
  {
    id: "franchisee-invoices",
    title: "Franchisee Invoice Admin",
    description:
      "Configure invoice recipients, store billing readiness, and royalty/ad-fund rate periods",
    href: "/app/analytics/franchisee-invoices",
    status: "ready",
    category: "plum_admin",
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
  },
  {
    id: "store-profiles",
    title: "Store Profiles",
    description: "View and edit store site information",
    href: "/app/analytics/store-profiles",
    status: "ready",
    category: "analytics",
  },
  {
    id: "franchisee-score-card",
    title: "Franchisee Score Card",
    description: "Store performance vs brand-wide comp peers",
    href: "/app/analytics/franchisee-score-card",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "cogs-items",
    title: "COGS Item Pricing",
    description:
      "Store item pricing and food-cost comparison (Sales vs USFoods DB)",
    href: "/app/analytics/cogs-items",
    status: "ready",
    category: "analytics",
  },
  {
    id: "cogs-model",
    title: "COGS Model",
    description: "Unmapped queue, item costs, and daily food cost metrics",
    href: "/app/analytics/cogs-model",
    status: "ready",
    category: "plum_admin",
    requiredCapability: "rusty.plum.admin",
  },
  {
    id: "momos",
    title: "Guest Sentiment & Ops Scorecard",
    description:
      "Momos ratings leaderboard, star distribution, CSAT, reply rate, and NPS across all Rusty Taco locations",
    href: "/app/analytics/momos",
  },
  {
    id: "ai-copilot",
    title: "AI Copilot",
    description: "Ask questions across sales, labor, invoices, and COGS",
    href: "/app/analytics/ai-copilot",
    status: "wip",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "franchisee",
    title: "Franchisee Dashboard",
    description: "Franchisee performance and store traffic insights",
    href: "/app/analytics/franchisee",
    status: "wip",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "dashboard-builder",
    title: "Dashboard Builder",
    description: "Build and customize analytics dashboards",
    href: "/app/analytics/dashboard-builder",
    status: "wip",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },
  {
    id: "leaderboard",
    title: "Store Leaderboard",
    description:
      "Full store rankings by net sales, YoY %, transactions, and avg check",
    href: "/app/analytics/leaderboard",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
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
    requiredBrand: "rusty_taco",
  },
  {
    id: "catering-loyalty",
    title: "Catering Loyalty & Customer DB",
    description: "Customer profiles, LTV, churn risk, and retention cohorts",
    href: "/app/analytics/catering-loyalty",
    status: "ready",
    category: "catering",
    requiredBrand: "rusty_taco",
  },

  // ── Store Analysis ───────────────────────────────────────────────────────────
  {
    id: "store-analysis",
    title: "Store Browser",
    description:
      "Browse all stores, search by name/location, click into a store's weekly dashboard",
    href: "/app/analytics/store-analysis",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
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
    requiredBrand: "rusty_taco",
  },

  // ── OLO ──────────────────────────────────────────────────────────────────────
  {
    id: "olo",
    title: "OLO Order Analytics",
    description:
      "Daily order volume, channel mix (direct/DoorDash/Uber), delivery vs pickup, and per-store breakdown",
    href: "/app/analytics/olo",
    status: "ready",
    category: "analytics",
    requiredBrand: "rusty_taco",
  },

  // ── Site Intelligence ────────────────────────────────────────────────────────
  {
    id: "site-zeus",
    title: "SiteZeus Site Analytics",
    description:
      "Location analytics from SiteZeus: Zeustimate AUV predictions, demographic heatmaps (Age 25–29), and traffic AADT by road",
    href: "/app/analytics/site-zeus",
    status: "ready",
    category: "intelligence",
    requiredBrand: "rusty_taco",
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
    requiredBrand: "rusty_taco",
  },
];
