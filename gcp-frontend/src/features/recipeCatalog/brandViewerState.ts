export type RecipeViewerBrand = "dunn_brothers" | "mooyah";

export const RECIPE_VIEWER_PATH = "/app/analytics/reciprofity-recipes";

type ViewerQuery = Record<string, string | string[] | undefined>;

export function isRecipeViewerBrand(
  value: unknown,
): value is RecipeViewerBrand {
  return value === "dunn_brothers" || value === "mooyah";
}

export function invalidRecipeBrand(query: ViewerQuery): boolean {
  return query.brand !== undefined && !isRecipeViewerBrand(query.brand);
}

export function requestedRecipeBrand(
  query: ViewerQuery,
): RecipeViewerBrand | undefined {
  if (isRecipeViewerBrand(query.brand)) return query.brand;
  if (query.brand !== undefined) return undefined;
  // Numeric IDs in existing Dunn bookmarks retain their source catalog,
  // even when Mooyah is the globally selected brand.
  if (
    [query.recipeId, query.ingredientId, query.productId].some(
      (value) => typeof value === "string" && /^\d+$/.test(value),
    )
  )
    return "dunn_brothers";
  return undefined;
}

export function recipeViewerTarget(
  brand: RecipeViewerBrand,
  nextQuery: Record<string, string> = {},
) {
  return {
    pathname: RECIPE_VIEWER_PATH,
    query: { ...nextQuery, brand },
  };
}

// Legacy year bookmarks now open the latest prices instead of silently
// restricting the user to the year they happened to bookmark.
export function recipeCatalogTarget(nextQuery: Record<string, string> = {}) {
  const { priceYear: _legacyPriceYear, ...query } = nextQuery;
  return recipeViewerTarget("mooyah", query);
}
