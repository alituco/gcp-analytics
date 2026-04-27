import React from "react";
import ContentLayout from "@/shared/layouts-components/layout/content-layout";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import OloDashboard from "@/src/features/oloDashboard/components/OloDashboard";

export default function OloPage() {
  useRequireAuth();
  return (
    <ContentLayout>
      <OloDashboard />
    </ContentLayout>
  );
}
