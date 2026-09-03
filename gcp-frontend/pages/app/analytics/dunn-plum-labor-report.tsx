import { DunnPlumLaborDashboard } from "@/src/features/rustyPlumLabor";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnPlumLaborDashboard, {
  moduleId: "rusty-plum-labor-report",
  moduleBrand: "dunn_brothers",
  auth: {
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnPlumLaborReportPage",
});
