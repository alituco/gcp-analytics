import { AnnualSalesDashboard } from "@/src/features/annualSales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(AnnualSalesDashboard, {
  moduleId: "annual-sales",
  moduleBrand: "rusty_taco",
  displayName: "AnnualSalesPage",
});
