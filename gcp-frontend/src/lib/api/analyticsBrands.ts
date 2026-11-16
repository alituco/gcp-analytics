import { accessFetch, parseAccessView } from "@/src/lib/access/client";
import { withBase } from "./client";

export type AnalyticsBrand = "rusty_taco" | "dunn_brothers";

const SUPPORTED_ANALYTICS_BRANDS = new Set<AnalyticsBrand>([
  "rusty_taco",
  "dunn_brothers",
]);

export function isAnalyticsBrand(value: unknown): value is AnalyticsBrand {
  return SUPPORTED_ANALYTICS_BRANDS.has(value as AnalyticsBrand);
}

export function analyticsBrandLabel(brand: AnalyticsBrand): string {
  return brand === "dunn_brothers" ? "Dunn Brothers" : "Rusty Taco";
}

/** A report's picker must reflect its own current grant, not another report's brands. */
export async function fetchAccessibleBrandsForModule(
  moduleId: string,
): Promise<string[]> {
  const response = await accessFetch(withBase("/api/auth/me"), {
    credentials: "include",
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
  return access
    ? brands.filter((brand) =>
        access.effectiveModulesByBrand[brand]?.includes(moduleId),
      )
    : brands;
}

export async function fetchAccessibleAnalyticsBrands(
  moduleId?: string,
): Promise<AnalyticsBrand[]> {
  if (moduleId)
    return (await fetchAccessibleBrandsForModule(moduleId)).filter(
      isAnalyticsBrand,
    );
  const response = await accessFetch(withBase("/api/auth/brands"), {
    credentials: "include",
  });
  if (!response.ok)
    throw new Error(`Failed to fetch brands: ${response.statusText}`);
  const payload = (await response.json()) as { brands?: unknown[] };
  return (payload.brands ?? []).filter(isAnalyticsBrand);
}
