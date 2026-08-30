import { NetSalesDashboard } from "@/src/features/netSales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(NetSalesDashboard, {
  moduleId: "net-sales",
  moduleBrand: "dunn_brothers",
  displayName: "NetSalesPage",
});
