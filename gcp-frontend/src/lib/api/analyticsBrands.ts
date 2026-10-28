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

export async function fetchAccessibleAnalyticsBrands(): Promise<
  AnalyticsBrand[]
> {
  const response = await fetch(withBase("/api/auth/brands"), {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch brands: ${response.statusText}`);
  }
  const payload = (await response.json()) as { brands?: unknown[] };
  return (payload.brands ?? []).filter(isAnalyticsBrand);
}
