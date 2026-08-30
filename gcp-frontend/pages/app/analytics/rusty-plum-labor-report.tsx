import { RustyPlumLaborDashboard } from "@/src/features/rustyPlumLabor";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(RustyPlumLaborDashboard, {
  moduleId: "rusty-plum-labor-report",
  moduleBrand: "rusty_taco",
  auth: {
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "RustyPlumLaborReportPage",
});
