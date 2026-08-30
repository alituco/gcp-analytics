import { PlumIngestionSettingsDashboard } from "@/src/features/plumIngestionSettings";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(PlumIngestionSettingsDashboard, {
  moduleId: "plum-ingestion-settings",
  auth: {
    requiredAnyCapabilities: ["rusty.plum.admin", "dunn.plum.admin"],
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "PlumIngestionSettingsPage",
});
