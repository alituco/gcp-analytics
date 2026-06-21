import { PlumDryRunsDashboard } from "@/src/features/plumIngestionSettings";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(PlumDryRunsDashboard, {
  auth: {
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "PlumDryRunsPage",
});
