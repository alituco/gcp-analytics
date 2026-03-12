import React from "react";

import { RustyPlumDailySalesDashboard } from "@/src/features/rustyPlumDailySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function RustyPlumDailySalesReportPage() {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <RustyPlumDailySalesDashboard />;
}

RustyPlumDailySalesReportPage.layout = "ContentLayout";
