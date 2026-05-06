import React from "react";

import { CogsModelDashboard } from "@/src/features/cogsModel";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function CogsModelPage() {
  const { checking } = useRequireAuth({
    requiredCapability: "rusty.plum.admin",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <CogsModelDashboard />;
}

CogsModelPage.layout = "ContentLayout";
