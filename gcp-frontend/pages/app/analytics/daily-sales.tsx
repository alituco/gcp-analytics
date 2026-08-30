import { DailySalesDashboard } from "@/src/features/dailySales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DailySalesDashboard, {
  moduleId: "daily-sales",
  displayName: "DailySalesPage",
});
