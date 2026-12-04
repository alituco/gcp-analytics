import { apiGet } from "@/src/lib/api/client";
import { parseCatalogId } from "./catalogDisplay";
import { salesDateError } from "./recipeSalesDisplay";
import type { RecipeSalesFilters, RecipeSalesResult } from "./recipeSalesTypes";

export function getCatalogRecipeSales(
  recipeId: string,
  filters: RecipeSalesFilters,
  purchasingLocationId: string | null,
  asOf?: string,
): Promise<{ sales: RecipeSalesResult }> {
  const id = parseCatalogId(recipeId);
  if (!id) throw new Error("This recipe catalog link is invalid.");
  const error = salesDateError(filters.startDate, filters.endDate);
  if (error) throw new Error(error);
  const params = new URLSearchParams(filters);
  if (purchasingLocationId)
    params.set("purchasingLocationId", purchasingLocationId);
  if (asOf) params.set("asOf", asOf);
  return apiGet(`/api/recipe-catalog/mooyah/recipes/${id}/sales?${params}`);
}
