import { DunnDataValidationDashboard } from "@/src/features/dataValidation";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DunnDataValidationDashboard, {
  auth: {
    requiredCapability: "data_validation.admin",
    requiredBrand: "dunn_brothers",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "DunnDataValidationPage",
});
