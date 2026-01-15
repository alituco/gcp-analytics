import { useRouter } from "next/router";
import { useEffect, useState } from "react";

import { withBase } from "../api/client";

/**
 * Client-side auth guard.
 * Redirects to `/` if session is invalid.
 */
export function useRequireAuth() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(withBase("/api/auth/me"), {
          credentials: "include",
        });
        if (!res.ok) {
          router.replace("/");
          return;
        }
      } catch {
        router.replace("/");
        return;
      } finally {
        setChecking(false);
      }
    })();
  }, [router]);

  return { checking };
}
