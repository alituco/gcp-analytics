import { DailyReportsDashboard } from "@/src/features/dailyReports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

const RustyDailyReportsEntry = () => (
  <DailyReportsDashboard initialBrand="rusty_taco" />
);

export default createAuthenticatedPage(RustyDailyReportsEntry, {
  moduleId: "daily-reports",
  moduleBrand: "rusty_taco",
  auth: {
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "RustyDailyReportsEntryPage",
});
