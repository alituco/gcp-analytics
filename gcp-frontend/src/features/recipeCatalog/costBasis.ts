// List, detail and histories use the latest eligible purchase prices across
// every loaded purchase year. Current recipe quantities remain unchanged.
export const MOOYAH_RECIPE_COST_BASIS = {
  basis: "latest_available_purchase_prices",
  label: "Latest purchase prices · All stores",
} as const;

export function purchaseCutoffLabel(asOf?: string | null): string | null {
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return null;
  const date = new Date(`${asOf}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function hasPurchaseHistorySource(
  metadata:
    | {
        sourceFile?: string | null;
        sourceFiles?: readonly string[];
      }
    | undefined,
): boolean {
  return Boolean(metadata?.sourceFile || metadata?.sourceFiles?.length);
}
