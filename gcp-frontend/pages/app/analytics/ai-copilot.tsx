import React from "react";

import { AiCopilotDashboard } from "@/src/features/aiCopilot";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function AiCopilotPage() {
  const { checking } = useRequireAuth({
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <AiCopilotDashboard />;
}

AiCopilotPage.layout = "ContentLayout";
