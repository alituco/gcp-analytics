import type { AccessView } from "../access/client";
import { isAnalyticsBrand } from "@/src/lib/api/analyticsBrands";

export type AuthLandingUser = {
  role?: string;
  accessProfile?: string;
  accessibleBrands?: unknown;
  capabilities?: unknown;
  access?: AccessView;
};

function franchiseeHourlyBrands(user: AuthLandingUser) {
  const access = user.access;
  if (
    !access?.contexts.length ||
    !access.contexts.every((context) => context.kind === "organization") ||
    !Array.isArray(user.accessibleBrands)
  )
    return [];
  return user.accessibleBrands
    .filter(isAnalyticsBrand)
    .filter((brand) =>
      access.effectiveModulesByBrand[brand]?.includes("hourly-sales"),
    );
}

export function selectAuthenticationBrand(
  user: AuthLandingUser,
  storedBrand: string | null,
  atSignIn = false,
): string | null {
  const hourly = atSignIn ? franchiseeHourlyBrands(user) : [];
  const brands = hourly.length
    ? hourly
    : Array.isArray(user.accessibleBrands)
      ? user.accessibleBrands
          .filter(isAnalyticsBrand)
          .filter(
            (brand) =>
              user.access?.version === 2 ||
              user.role === "admin" ||
              user.accessProfile !== "dbac_reporting" ||
              brand === "dunn_brothers",
          )
      : [];
  return storedBrand && brands.includes(storedBrand as (typeof brands)[number])
    ? storedBrand
    : (brands[0] ?? null);
}

export function getAuthLandingPath(user: AuthLandingUser): string {
  if (franchiseeHourlyBrands(user).length) return "/app/analytics/hourly-sales";
  const canReadDbac =
    Array.isArray(user.capabilities) &&
    user.capabilities.some(
      (capability) =>
        capability === "dbac.sales.read" || capability === "dbac.sales.manage",
    );
  return !selectAuthenticationBrand(user, null) && canReadDbac
    ? "/app/analytics/shopify-sales"
    : user.access?.version === 2
      ? "/app/analytics"
      : "/app/analytics/daily-sales";
}

export function isAuthProfileRouteAllowed(
  user: AuthLandingUser,
  pathname: string,
): boolean {
  if (
    user.access?.version === 2 ||
    user.role === "admin" ||
    user.accessProfile !== "dbac_reporting"
  )
    return true;
  return [
    "/app",
    "/app/account",
    "/app/analytics",
    "/app/analytics/daily-sales",
    "/app/analytics/weekly-sales",
    "/app/analytics/hourly-sales",
    "/app/analytics/shopify-sales",
    "/app/analytics/dbac-sales",
    "/app/analytics/store/[storeId]",
  ].includes(pathname);
}
