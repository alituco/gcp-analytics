import { WeeklySalesDashboard } from "@/src/features/weeklySales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(WeeklySalesDashboard, {
  displayName: "WeeklySalesPage",
});
