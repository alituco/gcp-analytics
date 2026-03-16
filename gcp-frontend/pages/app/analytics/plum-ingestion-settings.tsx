import React from "react";

import { PlumIngestionSettingsDashboard } from "@/src/features/plumIngestionSettings";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function PlumIngestionSettingsPage() {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <PlumIngestionSettingsDashboard />;
}

PlumIngestionSettingsPage.layout = "ContentLayout";
