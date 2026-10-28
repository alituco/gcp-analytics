import { useEffect } from "react";
import { useRouter } from "next/router";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { getBrandLandingPage } from "@/src/lib/auth/brandSelection";

export default function AppHome() {
  const { checking, selectedBrand } = useRequireAuth();
  const router = useRouter();

  useEffect(() => {
    if (checking) return;
    router.replace(getBrandLandingPage(selectedBrand));
  }, [checking, router, selectedBrand]);

  return null;
}

AppHome.layout = "ContentLayout";
