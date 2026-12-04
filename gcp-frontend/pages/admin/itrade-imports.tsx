import { ItradeImports } from "@/src/features/itradeImports/ItradeImports";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(ItradeImports, {
  moduleId: "itrade-imports",
  auth: {
    requiredCapability: "itrade.import",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "ItradeImportsPage",
});
