import React from "react";

import { CogsItemPricingDashboard } from "@/src/features/cogsItemPricing";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function CogsItemsPage() {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <CogsItemPricingDashboard />;
}

CogsItemsPage.layout = "ContentLayout";
