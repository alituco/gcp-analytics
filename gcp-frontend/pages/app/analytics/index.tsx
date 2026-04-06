import { useEffect } from "react";
import { useRouter } from "next/router";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const AnalyticsHomeRedirect = () => {
  const { checking } = useRequireAuth();
  const router = useRouter();

  useEffect(() => {
    if (checking) return;
    router.replace("/app/analytics/daily-sales");
  }, [checking, router]);

  return null;
};

AnalyticsHomeRedirect.layout = "ContentLayout";
export default AnalyticsHomeRedirect;
