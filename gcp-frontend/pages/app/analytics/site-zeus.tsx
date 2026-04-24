import React from "react";
import ContentLayout from "@/shared/layouts-components/layout/content-layout";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import SiteZeusDashboard from "@/src/features/siteZeus/components/SiteZeusDashboard";

export default function SiteZeusPage() {
  useRequireAuth();

  return (
    <ContentLayout>
      <SiteZeusDashboard />
    </ContentLayout>
  );
}
