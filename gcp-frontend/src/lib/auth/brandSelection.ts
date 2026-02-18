/**
 * Get the currently selected brand from localStorage
 */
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
}

/**
 * Set the selected brand
 */
export function setSelectedBrand(brandKey: string): void {
  if (typeof window === "undefined") return;
  localStorage.setItem("selectedBrand", brandKey);
}

/**
 * Get brand display name
 */
export function getBrandName(brandKey: string): string {
  const names: Record<string, string> = {
    rusty_taco: "Rusty Taco",
    dunn_brothers: "Dunn Brothers",
  };
  return names[brandKey] || brandKey;
}
