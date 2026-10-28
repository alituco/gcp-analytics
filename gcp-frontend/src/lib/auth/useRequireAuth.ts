import { useRouter } from "next/router";
import { useEffect, useState } from "react";

import { withBase } from "../api/client";
import {
  getAuthLandingPath,
  isAuthProfileRouteAllowed,
  selectAuthenticationBrand,
} from "./authLanding";

// Frontend-only local development bypass. Keep this opt-in so production builds
// always use the backend session and capability response.
const BYPASS_AUTH =
  process.env.NEXT_PUBLIC_BYPASS_AUTH === "true" &&
  process.env.NODE_ENV !== "production";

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
  accessProfile: "standard" | "dbac_reporting";
};

export type UseRequireAuthOptions = {
  redirectIfNoBrand?: boolean;
  requiredCapability?: string;
  requiredAnyCapabilities?: string[];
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
    requiredAnyCapabilities,
    requiredBrand,
    unauthorizedRedirect = "/app/analytics/daily-sales",
  } = options;
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessibleBrands, setAccessibleBrands] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [selectedBrand, setSelectedBrandState] = useState<string | null>(null);

  useEffect(() => {
    // Bypass auth for frontend development
    if (BYPASS_AUTH) {
      const bypassUser: AuthUser = {
        id: 0,
        email: "",
        role: "admin",
        franchisee_id: null,
        accessProfile: "standard",
        accessibleBrands: ["rusty_taco", "dunn_brothers"],
        capabilities: [
          "analytics.read",
          "dbac.sales.read",
          "dbac.sales.manage",
          "data_validation.admin",
          "dunn.lto.export",
          "dunn.lto.manage",
          "dunn.plum.admin",
          "features.preview",
          "rusty.plum.admin",
          "store_profiles.tags.edit",
          "store_profiles.edit",
        ],
      };
      const storedBrand = localStorage.getItem("selectedBrand");
      const nextSelectedBrand = bypassUser.accessibleBrands.includes(
        storedBrand ?? "",
      )
        ? storedBrand
        : bypassUser.accessibleBrands[0];
      if (nextSelectedBrand) {
        localStorage.setItem("selectedBrand", nextSelectedBrand);
      }
      setUser(bypassUser);
      setAccessibleBrands(bypassUser.accessibleBrands);
      setCapabilities(bypassUser.capabilities);
      setSelectedBrandState(nextSelectedBrand);
      setChecking(false);
      return;
    }

    (async () => {
      let keepCheckingForRedirect = false;
      try {
        const res = await fetch(withBase("/api/auth/me"), {
          credentials: "include",
        });
        if (!res.ok) {
          keepCheckingForRedirect = true;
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
          accessProfile:
            rawUser.accessProfile === "dbac_reporting"
              ? "dbac_reporting"
              : "standard",
          accessibleBrands: nextAccessibleBrands,
          capabilities: nextCapabilities,
        };

        setUser(nextUser);
        setAccessibleBrands(nextAccessibleBrands);
        setCapabilities(nextCapabilities);

        if (!isAuthProfileRouteAllowed(nextUser, router.pathname)) {
          keepCheckingForRedirect = true;
          router.replace(getAuthLandingPath(nextUser));
          return;
        }

        if (requiredBrand && !nextAccessibleBrands.includes(requiredBrand)) {
          keepCheckingForRedirect = true;
          router.replace(unauthorizedRedirect);
          return;
        }

        if (
          requiredCapability &&
          !nextCapabilities.includes(requiredCapability)
        ) {
          keepCheckingForRedirect = true;
          router.replace(unauthorizedRedirect);
          return;
        }

        if (
          requiredAnyCapabilities &&
          requiredAnyCapabilities.length > 0 &&
          !requiredAnyCapabilities.some((capability) =>
            nextCapabilities.includes(capability),
          )
        ) {
          keepCheckingForRedirect = true;
          router.replace(unauthorizedRedirect);
          return;
        }

        const storedBrand = localStorage.getItem("selectedBrand");
        const nextSelectedBrand = selectAuthenticationBrand(
          nextUser,
          storedBrand,
        );
        if (nextSelectedBrand) {
          localStorage.setItem("selectedBrand", nextSelectedBrand);
        } else {
          localStorage.removeItem("selectedBrand");
        }
        setSelectedBrandState(nextSelectedBrand);
      } catch {
        keepCheckingForRedirect = true;
        router.replace("/");
        return;
      } finally {
        if (!keepCheckingForRedirect) {
          setChecking(false);
        }
      }
    })();
  }, [
    redirectIfNoBrand,
    requiredBrand,
    requiredCapability,
    requiredAnyCapabilities,
    router,
    unauthorizedRedirect,
  ]);

  return {
    checking,
    user,
    accessibleBrands,
    capabilities,
    selectedBrand,
    hasBrandAccess: (brandKey: string) => accessibleBrands.includes(brandKey),
    hasCapability: (capability: string) => capabilities.includes(capability),
  };
}
