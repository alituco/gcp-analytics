import { useRouter } from "next/router";
import { useEffect, useState } from "react";

import { withBase } from "../api/client";

// Set to true to bypass authentication (for frontend development only)
const BYPASS_AUTH = true;

/**
 * Client-side auth guard.
 * Redirects to `/` if session is invalid.
 */
export function useRequireAuth() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    // Bypass auth for frontend development
    if (BYPASS_AUTH) {
      setChecking(false);
      return;
    }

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
