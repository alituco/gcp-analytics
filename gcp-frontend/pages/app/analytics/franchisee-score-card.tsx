import React from "react";

import { FranchiseeScorecardDashboard } from "@/src/features/franchiseeScorecard";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function FranchiseeScorecardPage() {
  const { checking } = useRequireAuth({
    requiredBrand: "rusty_taco",
    unauthorizedRedirect: "/app/analytics",
  });
  if (checking) return null;

  return <FranchiseeScorecardDashboard />;
}

FranchiseeScorecardPage.layout = "ContentLayout";
