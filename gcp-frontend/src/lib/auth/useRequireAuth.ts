import {
  readSelectedBrand,
  storeSelectedBrand,
  accessFetch,
  currentAccountAuthority,
  readActAsUser,
  type Impersonation,
} from "@/src/lib/access/client";
import { useRouter } from "next/router";
import { useEffect, useRef, useState } from "react";
import { shouldRedirectToSignIn } from "./authClient";
import { setAuthUnavailable } from "./authAvailability";
import {
  parseAccessView,
  enterAccountAccess,
  type AccessView,
} from "../access/client";
import { pendingInvitation } from "../access/invitationClient";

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
  authProvider?: "legacy" | "cognito" | "google";
  googleLinked?: boolean;
  access?: AccessView;
  canCreatePassword?: boolean;
  canSwitchAccounts?: boolean;
  impersonation?: Impersonation;
};

export type UseRequireAuthOptions = {
  redirectIfNoBrand?: boolean;
  requiredCapability?: string;
  requiredAnyCapabilities?: string[];
  requiredBrand?: string;
  unauthorizedRedirect?: string;
  guardedModuleId?: string;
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
    guardedModuleId,
  } = options;
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  // Query-only filters do not change the route's authentication requirements.
  // Next recreates the public router on navigation, including shallow updates.
  const pathname = router.pathname;
  const [checking, setChecking] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessibleBrands, setAccessibleBrands] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [selectedBrand, setSelectedBrandState] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const availabilityKey = Symbol("auth-check");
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
          "mooyah.plum.admin",
          "rusty.plum.admin",
          "store_profiles.tags.edit",
          "store_profiles.edit",
        ],
      };
      const storedBrand = readSelectedBrand();
      const nextSelectedBrand = bypassUser.accessibleBrands.includes(
        storedBrand ?? "",
      )
        ? storedBrand
        : bypassUser.accessibleBrands[0];
      if (nextSelectedBrand) {
        storeSelectedBrand(nextSelectedBrand);
      }
      setUser(bypassUser);
      setAccessibleBrands(bypassUser.accessibleBrands);
      setCapabilities(bypassUser.capabilities);
      setSelectedBrandState(nextSelectedBrand);
      setChecking(false);
      return;
    }

    setChecking(true);
    (async () => {
      let keepCheckingForRedirect = false;
      try {
        const res = await accessFetch(withBase("/api/auth/me"), {
          credentials: "include",
        });
        if (cancelled) return;
        if (!res.ok) {
          keepCheckingForRedirect = true;
          if (shouldRedirectToSignIn(res.status)) {
            setUser(null);
            setAccessibleBrands([]);
            setCapabilities([]);
            routerRef.current.replace(
              res.status === 403 ? "/?auth_error=access_denied" : "/",
            );
          } else {
            setAuthUnavailable(availabilityKey, true);
          }
          return;
        }

        const payload = (await res.json()) as {
          user?: Record<string, unknown>;
        };
        if (cancelled) return;
        const rawUser = payload.user;
        if (
          !rawUser ||
          !Number.isSafeInteger(Number(rawUser.id)) ||
          Number(rawUser.id) <= 0
        ) {
          throw new Error("Invalid session response");
        }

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
          authProvider: ["legacy", "cognito", "google"].includes(
            String(rawUser.authProvider),
          )
            ? (rawUser.authProvider as "legacy" | "cognito" | "google")
            : undefined,
          googleLinked: rawUser.googleLinked === true,
          access: parseAccessView(rawUser.access),
          canCreatePassword:
            rawUser.canCreatePassword === true && readActAsUser() === null,
          canSwitchAccounts: rawUser.canSwitchAccounts === true,
          impersonation: currentAccountAuthority()?.impersonation,
        };

        if (
          readActAsUser() === null &&
          pendingInvitation() &&
          pathname !== "/invite"
        ) {
          keepCheckingForRedirect = true;
          routerRef.current.replace("/invite");
          return;
        }

        if (nextUser.access) {
          if (nextUser.access.selectedContext !== "account")
            throw new Error("Account access is unavailable");
          enterAccountAccess();
        }

        setUser(nextUser);
        setAccessibleBrands(nextAccessibleBrands);
        setCapabilities(nextCapabilities);

        if (!isAuthProfileRouteAllowed(nextUser, pathname)) {
          keepCheckingForRedirect = true;
          routerRef.current.replace(getAuthLandingPath(nextUser));
          return;
        }

        if (requiredBrand && !nextAccessibleBrands.includes(requiredBrand)) {
          keepCheckingForRedirect = true;
          routerRef.current.replace(unauthorizedRedirect);
          return;
        }

        const modulePermissionReplacesLegacyCapability = Boolean(
          nextUser.access && guardedModuleId,
        );
        if (
          requiredCapability &&
          !modulePermissionReplacesLegacyCapability &&
          !nextCapabilities.includes(requiredCapability)
        ) {
          keepCheckingForRedirect = true;
          routerRef.current.replace(unauthorizedRedirect);
          return;
        }

        if (
          requiredAnyCapabilities &&
          !modulePermissionReplacesLegacyCapability &&
          requiredAnyCapabilities.length > 0 &&
          !requiredAnyCapabilities.some((capability) =>
            nextCapabilities.includes(capability),
          )
        ) {
          keepCheckingForRedirect = true;
          routerRef.current.replace(unauthorizedRedirect);
          return;
        }

        const storedBrand = readSelectedBrand();
        const nextSelectedBrand = selectAuthenticationBrand(
          nextUser,
          nextUser.access && requiredBrand ? requiredBrand : storedBrand,
          pathname === "/app",
        );
        if (nextSelectedBrand) {
          storeSelectedBrand(nextSelectedBrand);
        } else {
          storeSelectedBrand(null);
        }
        setSelectedBrandState(nextSelectedBrand);
      } catch {
        keepCheckingForRedirect = true;
        if (!cancelled) setAuthUnavailable(availabilityKey, true);
        return;
      } finally {
        if (!cancelled && !keepCheckingForRedirect) {
          setChecking(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      setAuthUnavailable(availabilityKey, false);
    };
  }, [
    redirectIfNoBrand,
    requiredBrand,
    requiredCapability,
    requiredAnyCapabilities,
    pathname,
    unauthorizedRedirect,
    guardedModuleId,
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
