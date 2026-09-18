import { CateringOverview } from "@/src/features/ezcaterOverview/CateringOverview";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(CateringOverview, {
  moduleId: "ezcater-overview",
  auth: { requiredCapability: "analytics.read" },
  displayName: "EzcaterOverviewPage",
});
