import { MomosDashboard } from "@/src/features/momosDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(MomosDashboard, {
  displayName: "MomosPage",
});
