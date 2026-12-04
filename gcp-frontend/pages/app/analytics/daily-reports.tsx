import { useState } from "react";
import { Form } from "react-bootstrap";
import {
  DailyReportsDashboard,
  type DailyReportBrand,
} from "@/src/features/dailyReports";
import ReadOnlyDailyReports from "@/src/features/dailyReports/components/ReadOnlyDailyReports";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";

const REPORT_ADMIN_CAPABILITIES = ["rusty.plum.admin", "dunn.plum.admin"];

const DailyReportsPage: AppPageComponent = () => {
  const [brandOverride, setBrandOverride] = useState<DailyReportBrand>();
  const { user, checking, moduleAccess } = useRequireAnalyticsModule(
    "daily-reports",
    {
      brandOverride,
      requiredAnyCapabilities: REPORT_ADMIN_CAPABILITIES,
      unauthorizedRedirect: "/app/analytics",
    },
  );
  if (
    checking ||
    !moduleAccess.activeBrand ||
    moduleAccess.activeBrand === "mooyah"
  )
    return null;
  if (!user?.access || user.access.canManagePlatform)
    return <DailyReportsDashboard />;
  return (
    <>
      {moduleAccess.availableBrands.length > 1 && (
        <Form.Select
          aria-label="Report brand"
          className="mb-3"
          value={moduleAccess.activeBrand}
          onChange={(event) => {
            const brand = event.target.value as DailyReportBrand;
            if (moduleAccess.availableBrands.includes(brand)) {
              setSelectedBrand(brand);
              setBrandOverride(brand);
            }
          }}
        >
          {moduleAccess.availableBrands.map((brand) => (
            <option key={brand} value={brand}>
              {brand === "rusty_taco" ? "Rusty Taco" : "Dunn Brothers"}
            </option>
          ))}
        </Form.Select>
      )}
      <ReadOnlyDailyReports
        key={moduleAccess.activeBrand}
        brand={moduleAccess.activeBrand}
      />
    </>
  );
};
DailyReportsPage.layout = "ContentLayout";
export default DailyReportsPage;
