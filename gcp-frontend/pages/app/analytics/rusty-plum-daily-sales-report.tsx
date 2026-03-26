import React from "react";

import { RustyPlumDailySalesDashboard } from "@/src/features/rustyPlumDailySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function RustyPlumDailySalesReportPage() {
  const { checking } = useRequireAuth({
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <RustyPlumDailySalesDashboard />;
}

RustyPlumDailySalesReportPage.layout = "ContentLayout";
