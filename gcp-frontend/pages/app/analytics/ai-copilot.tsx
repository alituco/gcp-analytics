import { AiCopilotDashboard } from "@/src/features/aiCopilot";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(AiCopilotDashboard, {
  auth: {
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "AiCopilotPage",
});
