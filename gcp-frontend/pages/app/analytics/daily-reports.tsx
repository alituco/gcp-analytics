import { useState } from "react";
import { useRouter } from "next/router";
import { Form } from "react-bootstrap";
import {
  DailyReportsDashboard,
  type DailyReportBrand,
} from "@/src/features/dailyReports";
import ReadOnlyDailyReports from "@/src/features/dailyReports/components/ReadOnlyDailyReports";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";
import { analyticsBrandLabel } from "@/src/lib/api/analyticsBrands";

const REPORT_ADMIN_CAPABILITIES = ["rusty.plum.admin", "dunn.plum.admin"];

const DailyReportsPage: AppPageComponent = () => {
  const router = useRouter();
  const [brandOverride, setBrandOverride] = useState<DailyReportBrand>();
  const { user, checking, moduleAccess } = useRequireAnalyticsModule(
    "daily-reports",
    {
      brandOverride:
        brandOverride ??
        (router.query.brand === "mooyah" ? "mooyah" : undefined),
      requiredAnyCapabilities: REPORT_ADMIN_CAPABILITIES,
      unauthorizedRedirect: "/app/analytics",
    },
  );
  if (checking || !moduleAccess.activeBrand) return null;
  if (!user?.access || user.access.canManagePlatform)
    return (
      <DailyReportsDashboard
        initialBrand={
          moduleAccess.activeBrand === "mooyah" ? "mooyah" : undefined
        }
      />
    );
  if (moduleAccess.activeBrand === "mooyah") return null;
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
              {analyticsBrandLabel(brand)}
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
