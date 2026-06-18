import { SiteZeusDashboard } from "@/src/features/siteZeus";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(SiteZeusDashboard, {
  displayName: "SiteZeusPage",
});
