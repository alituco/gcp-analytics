import { SiteZeusDashboard } from "@/src/features/siteZeus";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(SiteZeusDashboard, {
  moduleId: "site-zeus",
  moduleBrand: "rusty_taco",
  displayName: "SiteZeusPage",
});
