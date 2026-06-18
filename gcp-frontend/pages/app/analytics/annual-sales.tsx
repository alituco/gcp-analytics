import { AnnualSalesDashboard } from "@/src/features/annualSales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(AnnualSalesDashboard, {
  displayName: "AnnualSalesPage",
});
