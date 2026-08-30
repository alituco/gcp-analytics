import { OloDashboard } from "@/src/features/oloDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(OloDashboard, {
  moduleId: "olo",
  moduleBrand: "rusty_taco",
  displayName: "OloPage",
});
