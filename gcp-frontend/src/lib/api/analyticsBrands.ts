import { accessFetch } from "@/src/lib/access/client";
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

export async function fetchAccessibleAnalyticsBrands(): Promise<
  AnalyticsBrand[]
> {
  const response = await accessFetch(withBase("/api/auth/brands"), {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch brands: ${response.statusText}`);
  }
  const payload = (await response.json()) as { brands?: unknown[] };
  return (payload.brands ?? []).filter(isAnalyticsBrand);
}
