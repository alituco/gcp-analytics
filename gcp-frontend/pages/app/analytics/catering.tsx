import { CateringDashboard } from "@/src/features/cateringDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(CateringDashboard, {
  moduleId: "catering",
  moduleBrand: "rusty_taco",
  displayName: "CateringPage",
});
