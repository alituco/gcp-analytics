import { DunnDailyReportsDashboard } from "@/src/features/dunnDailyReports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnDailyReportsDashboard, {
  auth: {
    requiredCapability: "dunn.plum.admin",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnDailyReportsPage",
});
