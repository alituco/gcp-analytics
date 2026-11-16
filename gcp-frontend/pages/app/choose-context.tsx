import { useEffect } from "react";
import { useRouter } from "next/router";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { getAuthLandingPath } from "@/src/lib/auth/authLanding";

export default function ChooseContextPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  const router = useRouter();
  useEffect(() => {
    if (!checking)
      void router.replace(
        user?.access ? getAuthLandingPath(user) : "/app/analytics",
      );
  }, [checking, router, user]);
  return (
    <p className="p-4" role="status">
      Opening your dashboard…
    </p>
  );
}
ChooseContextPage.layout = "ContentLayout";
