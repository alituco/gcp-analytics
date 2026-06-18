import React from "react";

import { PlumMonthlyScrapesDashboard } from "@/src/features/plumIngestionSettings";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function PlumMonthlyScrapesPage() {
  const { checking } = useRequireAuth({
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <PlumMonthlyScrapesDashboard />;
}

PlumMonthlyScrapesPage.layout = "ContentLayout";
