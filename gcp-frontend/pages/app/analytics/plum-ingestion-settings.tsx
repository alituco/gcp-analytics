import { PlumIngestionSettingsDashboard } from "@/src/features/plumIngestionSettings";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(PlumIngestionSettingsDashboard, {
  auth: {
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "PlumIngestionSettingsPage",
});
