import { NetSalesDashboard } from "@/src/features/netSales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(NetSalesDashboard, {
  displayName: "NetSalesPage",
});
