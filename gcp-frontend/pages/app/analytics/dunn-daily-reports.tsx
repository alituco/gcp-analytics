import { DailyReportsDashboard } from "@/src/features/dailyReports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

const DunnDailyReportsEntry = () => (
  <DailyReportsDashboard initialBrand="dunn_brothers" />
);

export default createAuthenticatedPage(DunnDailyReportsEntry, {
  auth: {
    requiredCapability: "dunn.plum.admin",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnDailyReportsEntryPage",
});
