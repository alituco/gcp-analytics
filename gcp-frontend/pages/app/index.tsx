import { useEffect } from "react";
import { useRouter } from "next/router";

import { getAuthLandingPath } from "@/src/lib/auth/authLanding";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export default function AppHome() {
  const { checking, user } = useRequireAuth();
  const router = useRouter();

  useEffect(() => {
    if (checking) return;
    router.replace(getAuthLandingPath(user ?? {}));
  }, [checking, router, user]);

  return null;
}

AppHome.layout = "ContentLayout";
