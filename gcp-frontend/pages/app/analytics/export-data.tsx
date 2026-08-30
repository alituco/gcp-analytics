import { DataExportDashboard } from "@/src/features/dataExport";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

export default createAuthenticatedPage(DataExportDashboard, {
  moduleId: "export-data",
  auth: {
    requiredAnyCapabilities: ["analytics.read", "dunn.lto.export"],
    unauthorizedRedirect: "/app/analytics",
  },
  displayName: "ExportDataPage",
});
