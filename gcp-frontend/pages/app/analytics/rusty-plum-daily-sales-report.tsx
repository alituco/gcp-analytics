import { RustyPlumDailySalesDashboard } from "@/src/features/rustyPlumDailySales";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(RustyPlumDailySalesDashboard, {
  auth: {
    requiredCapability: "rusty.plum.admin",
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "RustyPlumDailySalesReportPage",
});
