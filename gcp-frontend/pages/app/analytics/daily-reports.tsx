import { DailyReportsDashboard } from "@/src/features/dailyReports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DailyReportsDashboard, {
  auth: {
    requiredAnyCapabilities: ["rusty.plum.admin", "dunn.plum.admin"],
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DailyReportsPage",
});
