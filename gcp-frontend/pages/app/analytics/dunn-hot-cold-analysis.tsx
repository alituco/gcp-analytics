import { DunnHotColdDashboard } from "@/src/features/dunnHotCold";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnHotColdDashboard, {
  moduleId: "dunn-hot-cold-analysis",
  moduleBrand: "dunn_brothers",
  auth: {
    requiredCapability: "dunn.plum.admin",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnHotColdAnalysisPage",
});
