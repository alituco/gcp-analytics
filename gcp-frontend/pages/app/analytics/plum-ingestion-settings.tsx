import React from "react";

import { PlumIngestionSettingsDashboard } from "@/src/features/plumIngestionSettings";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function PlumIngestionSettingsPage() {
  const { checking } = useRequireAuth({
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <PlumIngestionSettingsDashboard />;
}

PlumIngestionSettingsPage.layout = "ContentLayout";
