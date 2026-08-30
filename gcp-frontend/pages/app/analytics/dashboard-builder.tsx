import React from "react";
import Seo from "@/shared/layouts-components/seo/seo";
import dynamic from "next/dynamic";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

const DashboardBuilderPage = dynamic(
  () =>
    import("@/src/features/dashboardBuilder/components/DashboardBuilderPage"),
  { ssr: false },
);

function DashboardBuilder() {
  return (
    <>
      <Seo title="Dashboard Builder" />
      <DashboardBuilderPage />
    </>
  );
}

export default createAuthenticatedPage(DashboardBuilder, {
  moduleId: "dashboard-builder",
  moduleBrand: "rusty_taco",
  displayName: "DashboardBuilderPage",
});
