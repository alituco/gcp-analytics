import React from "react";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { StoreProfilesDashboard } from "@/src/features/storeProfiles";

export default function StoreProfilesPage() {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <StoreProfilesDashboard />;
}

StoreProfilesPage.layout = "ContentLayout";
