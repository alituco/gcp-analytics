import React from "react";

import { HourlySalesDashboard } from "@/src/features/hourlySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const HourlySalesPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <HourlySalesDashboard />;
};

HourlySalesPage.layout = "ContentLayout";
export default HourlySalesPage;
