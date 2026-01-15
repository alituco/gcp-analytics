import { useEffect } from "react";
import { useRouter } from "next/router";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function AppHome() {
  const { checking } = useRequireAuth();
  const router = useRouter();

  useEffect(() => {
    if (checking) return;
    router.replace("/app/analytics");
  }, [checking, router]);

  return null;
}

AppHome.layout = "ContentLayout";
