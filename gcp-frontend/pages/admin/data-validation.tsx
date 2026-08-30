import { DataValidationDashboard } from "@/src/features/dataValidation";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DataValidationDashboard, {
  moduleId: "data-validation",
  moduleBrand: "rusty_taco",
  auth: {
    requiredCapability: "data_validation.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DataValidationPage",
});
