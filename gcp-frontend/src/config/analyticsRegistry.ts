// Central registry for analytics pages.
// Add a new analytic by:
// 1) creating a page under `pages/app/analytics/<slug>.tsx`
// 2) adding an entry here

export type AnalyticsEntry = {
  id: string;
  title: string;
  description?: string;
  href: string;
  status?: "ready" | "wip";
  category?: "analytics" | "plum_admin";
  requiredCapability?:
    | "analytics.read"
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
    description: "Multi-unit franchise performance tracking",
    href: "/app/analytics/weekly-sales",
    status: "wip",
    category: "analytics",
  },
  {
    id: "net-sales",
    title: "Net Sales",
    description: "This week vs same week last year",
    href: "/app/analytics/net-sales",
    status: "wip",
    category: "analytics",
  },
  {
    id: "hourly-sales",
    title: "Hourly Sales",
    description: "Sales by hour",
    href: "/app/analytics/hourly-sales",
    status: "wip",
    category: "analytics",
  },
  {
    id: "annual-sales",
    title: "Annual Sales",
    description: "Sales by year",
    href: "/app/analytics/annual-sales",
    status: "wip",
    category: "analytics",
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
    id: "ai-copilot",
    title: "AI Copilot",
    description: "Ask questions across sales, labor, invoices, and COGS",
    href: "/app/analytics/ai-copilot",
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
];
