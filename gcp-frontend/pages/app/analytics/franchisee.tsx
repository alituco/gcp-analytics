import { FranchiseeDashboard } from "@/src/features/franchiseeDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(FranchiseeDashboard, {
  displayName: "FranchiseePage",
});
