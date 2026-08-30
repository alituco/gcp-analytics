import { StoreProfilesDashboard } from "@/src/features/storeProfiles";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(StoreProfilesDashboard, {
  moduleId: "store-profiles",
  displayName: "StoreProfilesPage",
});
