import {
  analyticsBrandLabel,
  isAnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { readSelectedBrand, storeSelectedBrand } from "@/src/lib/access/client";
/**
 * Get the currently selected brand from localStorage
 */
export function getSelectedBrand(): string | null {
  if (typeof window === "undefined") return null;
  return readSelectedBrand();
}

/**
 * Clear the selected brand (e.g., on logout or brand switch)
 */
export function clearSelectedBrand(): void {
  if (typeof window === "undefined") return;
  storeSelectedBrand(null);
}

/**
 * Set the selected brand
 */
export function setSelectedBrand(brandKey: string): void {
  if (typeof window === "undefined") return;
  storeSelectedBrand(brandKey);
}

/**
 * Get brand display name
 */
export function getBrandName(brandKey: string): string {
  return isAnalyticsBrand(brandKey) ? analyticsBrandLabel(brandKey) : brandKey;
}
