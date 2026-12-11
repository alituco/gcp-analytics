import { useEffect, useMemo } from "react";
import { useRouter } from "next/router";

import type { AnalyticsModuleId } from "@/src/config/analyticsRegistry";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import { getAnalyticsModuleAccess } from "@/src/lib/auth/moduleAccess";
import {
  useRequireAuth,
  type UseRequireAuthOptions,
} from "@/src/lib/auth/useRequireAuth";

export type RequireAnalyticsModuleOptions = UseRequireAuthOptions & {
  brandOverride?: AnalyticsBrand;
  brandPreference?: AnalyticsBrand;
};

export function useRequireAnalyticsModule(
  moduleId: AnalyticsModuleId | undefined,
  options: RequireAnalyticsModuleOptions = {},
) {
  const {
    brandOverride,
    brandPreference,
    unauthorizedRedirect,
    ...authOptions
  } = options;
  const router = useRouter();
  const auth = useRequireAuth({
    ...authOptions,
    guardedModuleId: moduleId,
    redirectIfNoBrand: false,
    unauthorizedRedirect,
  });
  const access = useMemo(() => {
    if (!moduleId) {
      return {
        allowed: true,
        activeBrand: null,
        availableBrands: [],
        href: "",
        reason: "allowed" as const,
      };
    }
    return getAnalyticsModuleAccess(moduleId, {
      role: auth.user?.role,
      accessProfile: auth.user?.accessProfile,
      access: auth.user?.access,
      accessibleBrands: auth.accessibleBrands,
      capabilities: auth.capabilities,
      selectedBrand: brandPreference ?? auth.selectedBrand,
      brandOverride,
    });
  }, [
    auth.user?.role,
    auth.user?.accessProfile,
    auth.user?.access,
    auth.accessibleBrands,
    auth.capabilities,
    auth.selectedBrand,
    brandOverride,
    brandPreference,
    moduleId,
  ]);

  useEffect(() => {
    if (!moduleId || auth.checking || access.allowed) return;
    void router.replace(unauthorizedRedirect ?? "/app/analytics");
  }, [access.allowed, auth.checking, moduleId, router, unauthorizedRedirect]);

  return {
    ...auth,
    checking: auth.checking || !access.allowed,
    moduleAccess: access,
  };
}
