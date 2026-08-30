import { HourlySalesDashboard } from "@/src/features/hourlySales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(HourlySalesDashboard, {
  moduleId: "hourly-sales",
  displayName: "HourlySalesPage",
});
