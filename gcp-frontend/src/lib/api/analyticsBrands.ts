import {
  accessFetch,
  parseAccessView,
  type AccessView,
} from "@/src/lib/access/client";
import { withBase } from "./client";

export type AnalyticsBrand = "rusty_taco" | "dunn_brothers" | "mooyah";

const SUPPORTED_ANALYTICS_BRANDS = new Set<AnalyticsBrand>([
  "rusty_taco",
  "dunn_brothers",
  "mooyah",
]);

export function isAnalyticsBrand(value: unknown): value is AnalyticsBrand {
  return SUPPORTED_ANALYTICS_BRANDS.has(value as AnalyticsBrand);
}

export function analyticsBrandLabel(brand: AnalyticsBrand): string {
  if (brand === "mooyah") return "MOOYAH";
  return brand === "dunn_brothers" ? "Dunn Brothers" : "Rusty Taco";
}

export function accessibleBrandsForModule(
  user: { accessibleBrands: readonly string[]; access?: AccessView },
  moduleId: string,
): string[] {
  return user.access
    ? user.accessibleBrands.filter((brand) =>
        user.access!.effectiveModulesByBrand[brand]?.includes(moduleId),
      )
    : [...user.accessibleBrands];
}

/** A report's picker must reflect its own current grant, not another report's brands. */
export async function fetchAccessibleBrandsForModule(
  moduleId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await accessFetch(withBase("/api/auth/me"), {
    credentials: "include",
    signal,
  });
  if (!response.ok)
    throw new Error(`Failed to fetch brands: ${response.statusText}`);
  const payload = await response.json();
  const user = payload?.user;
  const brands: string[] = Array.isArray(user?.accessibleBrands)
    ? user.accessibleBrands.filter(
        (brand: unknown): brand is string => typeof brand === "string",
      )
    : [];
  const access = parseAccessView(user?.access);
  return accessibleBrandsForModule(
    { accessibleBrands: brands, access },
    moduleId,
  );
}

export async function fetchAccessibleAnalyticsBrands(
  moduleId?: string,
  signal?: AbortSignal,
): Promise<AnalyticsBrand[]> {
  if (moduleId)
    return (await fetchAccessibleBrandsForModule(moduleId, signal)).filter(
      isAnalyticsBrand,
    );
  const response = await accessFetch(withBase("/api/auth/brands"), {
    credentials: "include",
    signal,
  });
  if (!response.ok)
    throw new Error(`Failed to fetch brands: ${response.statusText}`);
  const payload = (await response.json()) as { brands?: unknown[] };
  return (payload.brands ?? []).filter(isAnalyticsBrand);
}
