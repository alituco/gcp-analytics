import { FranchiseeScorecardDashboard } from "@/src/features/franchiseeScorecard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(FranchiseeScorecardDashboard, {
  auth: {
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "FranchiseeScorecardPage",
});
