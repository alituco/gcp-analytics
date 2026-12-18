import { DailyReportsDashboard } from "@/src/features/dailyReports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DailyReportsDashboard, {
  moduleId: "daily-reports",
  auth: { unauthorizedRedirect: "/app/analytics" },
  displayName: "DailyReportsPage",
});
