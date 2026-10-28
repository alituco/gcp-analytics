import { ApiError, apiGet, withBase } from "@/src/lib/api/client";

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

function entityPath(
  entity: "recipes" | "ingredients" | "products",
  id: string,
): string {
  const catalogId = parseCatalogId(id);
  if (!catalogId) throw new Error("This recipe catalog link is invalid.");
  return `${ROOT}/${entity}/${catalogId}`;
}

function locationQuery(locationId?: string | null): string {
  return locationId ? `?locationId=${encodeURIComponent(locationId)}` : "";
}

export function listCatalogRecipes(
  locationId?: string | null,
): Promise<CatalogRecipeListResponse> {
  return apiGet<CatalogRecipeListResponse>(
    `${ROOT}/recipes${locationQuery(locationId)}`,
  );
}

export function getCatalogRecipe(
  id: string,
  locationId?: string | null,
): Promise<CatalogRecipeResponse> {
  return apiGet<CatalogRecipeResponse>(
    `${entityPath("recipes", id)}${locationQuery(locationId)}`,
  );
}

export function getCatalogIngredient(
  id: string,
): Promise<CatalogIngredientResponse> {
  return apiGet<CatalogIngredientResponse>(entityPath("ingredients", id));
}

export function getCatalogProduct(id: string): Promise<CatalogProductResponse> {
  return apiGet<CatalogProductResponse>(entityPath("products", id));
}

export function getCatalogRecipeCostHistory(
  id: string,
): Promise<{ history: CatalogRecipeCostHistory }> {
  return apiGet(`${entityPath("recipes", id)}/cost-history`);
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
  const response = await fetch(withBase(path), {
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
  return response.json() as Promise<CatalogProductMatchSaveResponse>;
}
