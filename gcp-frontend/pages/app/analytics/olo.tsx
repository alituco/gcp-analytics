import { OloDashboard } from "@/src/features/oloDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(OloDashboard, {
  displayName: "OloPage",
});
