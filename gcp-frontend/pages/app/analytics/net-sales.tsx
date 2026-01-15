import React from "react";

import { NetSalesDashboard } from "@/src/features/netSales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const NetSalesPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <NetSalesDashboard />;
};

NetSalesPage.layout = "ContentLayout";
export default NetSalesPage;
