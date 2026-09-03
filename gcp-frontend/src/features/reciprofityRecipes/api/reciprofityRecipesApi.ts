import { apiGet } from "@/src/lib/api/client";

import type {
  ReciprofityRecipeDetailResponse,
  ReciprofityRecipeListResponse,
} from "./types";

const RECIPES_PATH = "/api/dunn/reciprofity/recipes";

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
