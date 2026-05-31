import React from "react";

import { PlumDryRunsDashboard } from "@/src/features/plumIngestionSettings";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function PlumDryRunsPage() {
  const { checking } = useRequireAuth({
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <PlumDryRunsDashboard />;
}

PlumDryRunsPage.layout = "ContentLayout";
