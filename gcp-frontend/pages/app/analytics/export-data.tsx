import { DataExportDashboard } from "@/src/features/dataExport";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DataExportDashboard, {
  moduleId: "export-data",
  auth: {
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "ExportDataPage",
});
