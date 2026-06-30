import { FranchiseeInvoicesAdminDashboard } from "@/src/features/franchiseeInvoices";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(FranchiseeInvoicesAdminDashboard, {
  auth: {
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  },
  displayName: "FranchiseeInvoicesAdminPage",
});
