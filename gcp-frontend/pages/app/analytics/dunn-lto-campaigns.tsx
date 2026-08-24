import { DunnLtoCampaignsDashboard } from "@/src/features/dunnLtoCampaigns";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnLtoCampaignsDashboard, {
  auth: {
    requiredCapability: "dunn.lto.manage",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnLtoCampaignsPage",
});
