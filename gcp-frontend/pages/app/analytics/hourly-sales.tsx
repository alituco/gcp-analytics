import { HourlySalesDashboard } from "@/src/features/hourlySales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(HourlySalesDashboard, {
  displayName: "HourlySalesPage",
});
