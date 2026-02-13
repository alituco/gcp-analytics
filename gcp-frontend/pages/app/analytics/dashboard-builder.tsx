import React from "react";
import Seo from "@/shared/layouts-components/seo/seo";
import dynamic from "next/dynamic";

const DashboardBuilderPage = dynamic(
  () =>
    import("@/src/features/dashboardBuilder/components/DashboardBuilderPage"),
  { ssr: false },
);

export default function DashboardBuilder() {
  return (
    <>
      <Seo title="Dashboard Builder" />
      <DashboardBuilderPage />
    </>
  );
}
