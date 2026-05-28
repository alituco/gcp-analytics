import React from "react";

import { DataExportDashboard } from "@/src/features/dataExport";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function ExportDataPage() {
  const { checking } = useRequireAuth({
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <DataExportDashboard />;
}

ExportDataPage.layout = "ContentLayout";
