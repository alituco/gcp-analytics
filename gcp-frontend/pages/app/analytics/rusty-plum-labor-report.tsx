import React from "react";

import { RustyPlumLaborDashboard } from "@/src/features/rustyPlumLabor";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function RustyPlumLaborReportPage() {
  const { checking } = useRequireAuth({
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <RustyPlumLaborDashboard />;
}

RustyPlumLaborReportPage.layout = "ContentLayout";
