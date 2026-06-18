import { RustyPlumLaborDashboard } from "@/src/features/rustyPlumLabor";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(RustyPlumLaborDashboard, {
  auth: {
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "RustyPlumLaborReportPage",
});
