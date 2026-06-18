import { CogsModelDashboard } from "@/src/features/cogsModel";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(CogsModelDashboard, {
  auth: {
    requiredCapability: "rusty.plum.admin",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "CogsModelPage",
});
