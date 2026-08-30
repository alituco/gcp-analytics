import { DunnLtoCampaignsDashboard } from "@/src/features/dunnLtoCampaigns";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnLtoCampaignsDashboard, {
  moduleId: "dunn-lto-campaigns",
  moduleBrand: "dunn_brothers",
  auth: {
    requiredCapability: "dunn.lto.manage",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnLtoCampaignsPage",
});
