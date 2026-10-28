/**
 * Get the currently selected brand from localStorage
 */
export const BRAND_SELECTION_EVENT = "analytics-brand-selection";

export function getSelectedBrand(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("selectedBrand");
}

/**
 * Clear the selected brand (e.g., on logout or brand switch)
 */
export function clearSelectedBrand(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem("selectedBrand");
  window.dispatchEvent(new Event(BRAND_SELECTION_EVENT));
}

/**
 * Set the selected brand
 */
export function setSelectedBrand(brandKey: string): void {
  if (typeof window === "undefined") return;
  localStorage.setItem("selectedBrand", brandKey);
  window.dispatchEvent(new Event(BRAND_SELECTION_EVENT));
}

/**
 * Get brand display name
 */
export function getBrandName(brandKey: string): string {
  const names: Record<string, string> = {
    rusty_taco: "Rusty Taco",
    dunn_brothers: "Dunn Brothers",
    mooyah: "MOOYAH",
  };
  return names[brandKey] || brandKey;
}

export function getBrandLandingPage(brandKey: string | null): string {
  return brandKey === "mooyah"
    ? "/app/analytics/reciprofity-recipes?brand=mooyah"
    : "/app/analytics/daily-sales";
}
