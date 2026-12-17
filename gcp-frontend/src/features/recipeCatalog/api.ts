import { accessFetch } from "@/src/lib/access/client";
import { ApiError, apiGet, withBase } from "@/src/lib/api/client";
import { notifyPricingChange } from "./pricingRevision";

import { parseCatalogId } from "./catalogDisplay";
import type {
  CatalogIngredientResponse,
  CatalogRecipeListResponse,
  CatalogRecipeResponse,
  CatalogProductResponse,
  CatalogRecipeCostHistory,
  CatalogProductMatchListResponse,
  CatalogProductMatchReviewDecision,
  CatalogProductMatchSaveResponse,
} from "./types";

const ROOT = "/api/recipe-catalog/mooyah";

export function listCatalogRecipeIndex(signal?: AbortSignal, asOf?: string) {
  return apiGet<CatalogRecipeListResponse>(
    `${ROOT}/recipes?view=index${asOf ? "&asOf=" + encodeURIComponent(asOf) : ""}`,
    signal,
  );
}

function entityPath(
  entity: "recipes" | "ingredients" | "products",
  id: string,
): string {
  const catalogId = parseCatalogId(id);
  if (!catalogId) throw new Error("This recipe catalog link is invalid.");
  return `${ROOT}/${entity}/${catalogId}`;
}

function locationQuery(locationId?: string | null, asOf?: string): string {
  const query = new URLSearchParams();
  if (locationId) query.set("locationId", locationId);
  if (asOf) query.set("asOf", asOf);
  return query.size ? `?${query}` : "";
}

export function listCatalogRecipes(
  locationId?: string | null,
  signal?: AbortSignal,
  asOf?: string,
): Promise<CatalogRecipeListResponse> {
  return apiGet<CatalogRecipeListResponse>(
    `${ROOT}/recipes${locationQuery(locationId, asOf)}`,
    signal,
  );
}

export function getCatalogRecipe(
  id: string,
  locationId?: string | null,
  signal?: AbortSignal,
  asOf?: string,
): Promise<CatalogRecipeResponse> {
  return apiGet<CatalogRecipeResponse>(
    `${entityPath("recipes", id)}${locationQuery(locationId, asOf)}`,
    signal,
  );
}

export function getCatalogIngredient(
  id: string,
  signal?: AbortSignal,
): Promise<CatalogIngredientResponse> {
  return apiGet<CatalogIngredientResponse>(
    entityPath("ingredients", id),
    signal,
  );
}

export function getCatalogProduct(
  id: string,
  signal?: AbortSignal,
): Promise<CatalogProductResponse> {
  return apiGet<CatalogProductResponse>(entityPath("products", id), signal);
}

export function getCatalogRecipeCostHistory(
  id: string,
  signal?: AbortSignal,
  asOf?: string,
): Promise<{ history: CatalogRecipeCostHistory }> {
  const query = new URLSearchParams();
  if (asOf) query.set("asOf", asOf);
  query.set("view", "chart");
  return apiGet(`${entityPath("recipes", id)}/cost-history?${query}`, signal);
}

export function listCatalogProductMatches(): Promise<CatalogProductMatchListResponse> {
  return apiGet(`${ROOT}/product-matches`);
}

export async function saveCatalogProductMatchReview(
  ingredientId: string,
  productId: string,
  input: {
    decision: CatalogProductMatchReviewDecision;
    notes: string;
    expectedVersion: number;
  },
): Promise<CatalogProductMatchSaveResponse> {
  const ingredient = parseCatalogId(ingredientId);
  const product = parseCatalogId(productId);
  if (!ingredient || !product)
    throw new Error("This product match link is invalid.");
  const path = `${ROOT}/product-matches/${ingredient}/${product}`;
  const response = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = "Unable to save this product match. Please try again.";
    try {
      const detail = JSON.parse(text) as { detail?: unknown };
      if (typeof detail.detail === "string") message = detail.detail;
    } catch {
      if (response.status === 409)
        message = "This match changed elsewhere. Reload it before saving.";
    }
    throw new ApiError(message, response.status, text);
  }
  notifyPricingChange();
  return response.json() as Promise<CatalogProductMatchSaveResponse>;
}
