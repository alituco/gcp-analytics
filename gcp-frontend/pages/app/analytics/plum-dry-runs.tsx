import { PlumDryRunsDashboard } from "@/src/features/plumIngestionSettings";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(PlumDryRunsDashboard, {
  moduleId: "plum-ingestion-settings",
  auth: {
    requiredAnyCapabilities: [
      "rusty.plum.admin",
      "dunn.plum.admin",
      "mooyah.plum.admin",
    ],
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "PlumDryRunsPage",
});
