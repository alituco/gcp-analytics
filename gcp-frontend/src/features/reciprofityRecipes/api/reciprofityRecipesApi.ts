import { accessFetch } from "@/src/lib/access/client";
import { ApiError, apiGet, withBase } from "@/src/lib/api/client";

import type {
  ReciprofityIngredientDetailResponse,
  ReciprofityProductDetailResponse,
  ReciprofityRecipeDetailResponse,
  ReciprofityRecipeListResponse,
  ReciprofityRecipeTag,
  ReciprofityRecipeTagsResponse,
} from "./types";

const CATALOG_PATH = "/api/dunn/reciprofity";
const RECIPES_PATH = `${CATALOG_PATH}/recipes`;

export function listReciprofityRecipes(): Promise<ReciprofityRecipeListResponse> {
  return apiGet<ReciprofityRecipeListResponse>(RECIPES_PATH);
}

export function getReciprofityRecipe(
  recipeId: string,
): Promise<ReciprofityRecipeDetailResponse> {
  return apiGet<ReciprofityRecipeDetailResponse>(
    `${RECIPES_PATH}/${encodeURIComponent(String(recipeId))}`,
  );
}

export function getReciprofityIngredient(
  ingredientId: string,
): Promise<ReciprofityIngredientDetailResponse> {
  return apiGet<ReciprofityIngredientDetailResponse>(
    `${CATALOG_PATH}/ingredients/${encodeURIComponent(String(ingredientId))}`,
  );
}

export function getReciprofityProduct(
  productId: string,
): Promise<ReciprofityProductDetailResponse> {
  return apiGet<ReciprofityProductDetailResponse>(
    `${CATALOG_PATH}/products/${encodeURIComponent(String(productId))}`,
  );
}

export async function putReciprofityRecipeTags(
  recipeId: string,
  tags: ReciprofityRecipeTag[],
): Promise<ReciprofityRecipeTagsResponse> {
  const path = `${RECIPES_PATH}/${encodeURIComponent(String(recipeId))}/tags`;
  const response = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tags }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new ApiError(
      `PUT ${path} failed (${response.status}): ${text || response.statusText}`,
      response.status,
      text,
    );
  }

  return (await response.json()) as ReciprofityRecipeTagsResponse;
}
