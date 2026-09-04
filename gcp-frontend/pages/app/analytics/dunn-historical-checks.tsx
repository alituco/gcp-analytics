import { DunnHistoricalChecksViewer } from "@/src/features/dunnHistoricalChecks";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnHistoricalChecksViewer, {
  moduleId: "dunn-historical-checks",
  moduleBrand: "dunn_brothers",
  auth: {
    requiredBrand: "dunn_brothers",
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnHistoricalChecksPage",
});
