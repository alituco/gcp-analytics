import { useRouter } from "next/router";
import { useEffect, useState } from "react";

import { withBase } from "../api/client";

// Set to true to bypass authentication (for frontend development only)
const BYPASS_AUTH = false;

/**
 * Client-side auth guard.
 * Redirects to `/` if session is invalid, or `/brand-select` if no brand selected.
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

        // Check if brand is selected
        const selectedBrand = localStorage.getItem("selectedBrand");
        if (!selectedBrand) {
          router.replace("/brand-select");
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
