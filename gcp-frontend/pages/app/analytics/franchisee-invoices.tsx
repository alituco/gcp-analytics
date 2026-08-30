import { FranchiseeInvoicesAdminDashboard } from "@/src/features/franchiseeInvoices";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(FranchiseeInvoicesAdminDashboard, {
  moduleId: "franchisee-invoices",
  moduleBrand: "rusty_taco",
  auth: {
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  },
  displayName: "FranchiseeInvoicesAdminPage",
});
