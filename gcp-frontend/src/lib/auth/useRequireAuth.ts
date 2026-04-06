import { useRouter } from "next/router";
import { useEffect, useState } from "react";

import { withBase } from "../api/client";

// Set to true to bypass authentication (for frontend development only)
const BYPASS_AUTH = false;

/**
 * Client-side auth guard.
 * Redirects to `/` if session is invalid.
 */
export type AuthUser = {
  id: number;
  email: string;
  role: string;
  franchisee_id: number | null;
  accessibleBrands: string[];
  capabilities: string[];
};

type UseRequireAuthOptions = {
  redirectIfNoBrand?: boolean;
  requiredCapability?: string;
  requiredBrand?: string;
  unauthorizedRedirect?: string;
};

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v ?? "").trim()).filter(Boolean);
}

export function useRequireAuth(options: UseRequireAuthOptions = {}) {
  const {
    redirectIfNoBrand = true,
    requiredCapability,
    requiredBrand,
    unauthorizedRedirect = "/app/analytics/daily-sales",
  } = options;
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessibleBrands, setAccessibleBrands] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);

  useEffect(() => {
    // Bypass auth for frontend development
    if (BYPASS_AUTH) {
      const bypassUser: AuthUser = {
        id: 0,
        email: "",
        role: "admin",
        franchisee_id: null,
        accessibleBrands: ["rusty_taco", "dunn_brothers"],
        capabilities: [
          "analytics.read",
          "rusty.plum.admin",
          "store_profiles.edit",
        ],
      };
      setUser(bypassUser);
      setAccessibleBrands(bypassUser.accessibleBrands);
      setCapabilities(bypassUser.capabilities);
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

        const payload = (await res.json()) as {
          user?: Record<string, unknown>;
        };
        const rawUser = payload.user ?? {};

        const nextAccessibleBrands = normalizeStringArray(
          rawUser.accessibleBrands,
        );
        const nextCapabilities = normalizeStringArray(rawUser.capabilities);
        const nextUser: AuthUser = {
          id: Number(rawUser.id ?? 0),
          email: String(rawUser.email ?? ""),
          role: String(rawUser.role ?? ""),
          franchisee_id:
            rawUser.franchisee_id === null ||
            rawUser.franchisee_id === undefined
              ? null
              : Number(rawUser.franchisee_id),
          accessibleBrands: nextAccessibleBrands,
          capabilities: nextCapabilities,
        };

        setUser(nextUser);
        setAccessibleBrands(nextAccessibleBrands);
        setCapabilities(nextCapabilities);

        if (requiredBrand && !nextAccessibleBrands.includes(requiredBrand)) {
          router.replace(unauthorizedRedirect);
          return;
        }

        if (
          requiredCapability &&
          !nextCapabilities.includes(requiredCapability)
        ) {
          router.replace(unauthorizedRedirect);
          return;
        }

        if (redirectIfNoBrand && nextAccessibleBrands.length > 0) {
          const selectedBrand = localStorage.getItem("selectedBrand");
          if (!selectedBrand || !nextAccessibleBrands.includes(selectedBrand)) {
            localStorage.setItem("selectedBrand", nextAccessibleBrands[0]);
          }
        }
      } catch {
        router.replace("/");
        return;
      } finally {
        setChecking(false);
      }
    })();
  }, [
    redirectIfNoBrand,
    requiredBrand,
    requiredCapability,
    router,
    unauthorizedRedirect,
  ]);

  return {
    checking,
    user,
    accessibleBrands,
    capabilities,
    hasBrandAccess: (brandKey: string) => accessibleBrands.includes(brandKey),
    hasCapability: (capability: string) => capabilities.includes(capability),
  };
}
