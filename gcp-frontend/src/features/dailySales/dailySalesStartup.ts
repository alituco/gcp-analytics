import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";

export function resolveDailySalesBrand(
  accessibleBrands: readonly unknown[],
  persistedBrand: unknown,
): AnalyticsBrand | null {
  const supportedBrands = accessibleBrands.filter(isAnalyticsBrand);

  if (
    isAnalyticsBrand(persistedBrand) &&
    supportedBrands.includes(persistedBrand)
  ) {
    return persistedBrand;
  }

  // Preserve the existing Rusty-first default for multi-brand users while a
  // single-brand Dunn user resolves directly to Dunn.
  if (supportedBrands.includes("rusty_taco")) return "rusty_taco";
  return supportedBrands[0] ?? null;
}

export function isDailySalesRequestReady(input: {
  loadingBrands: boolean;
  loadingStores: boolean;
  selectedBrand: AnalyticsBrand | null;
  loadedStoresBrand: AnalyticsBrand | null;
}): boolean {
  return (
    !input.loadingBrands &&
    !input.loadingStores &&
    input.selectedBrand !== null &&
    input.loadedStoresBrand === input.selectedBrand
  );
}
