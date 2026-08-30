import { CogsItemPricingDashboard } from "@/src/features/cogsItemPricing";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(CogsItemPricingDashboard, {
  moduleId: "cogs-items",
  moduleBrand: "rusty_taco",
  displayName: "CogsItemsPage",
});
