import { FranchiseeDashboard } from "@/src/features/franchiseeDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(FranchiseeDashboard, {
  moduleId: "franchisee",
  moduleBrand: "rusty_taco",
  displayName: "FranchiseePage",
});
