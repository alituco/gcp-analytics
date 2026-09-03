export type ReciprofityMoney = string | number | null;

export const RECIPROFITY_RECIPE_TAGS = [
  "current",
  "archive_historic",
  "lto_summer",
  "lto_fall",
  "lto_spring",
  "lto_winter",
] as const;

export type ReciprofityRecipeTag = (typeof RECIPROFITY_RECIPE_TAGS)[number];

export type ReciprofityRecipeEconomics = {
  sellsForAmount: ReciprofityMoney;
  yieldCostAmount: ReciprofityMoney;
  portionCostAmount: ReciprofityMoney;
  marginFraction: ReciprofityMoney;
  pluCode: string | null;
  allergensRaw?: string | null;
};

export type ReciprofityRecipeSummary = ReciprofityRecipeEconomics & {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  componentCount: number;
  tags: ReciprofityRecipeTag[];
};

export type ReciprofityRecipeListResponse = {
  brandKey: "dunn_brothers";
  total: number;
  recipes: ReciprofityRecipeSummary[];
};

export type ReciprofityRecipePriceHistoryPoint = {
  historyRowId: string;
  effectiveDate: string | null;
  description: string | null;
  sellsForAmount: ReciprofityMoney;
  yieldCostAmount: ReciprofityMoney;
  marginFoodCostPercent: ReciprofityMoney;
  servings: ReciprofityMoney;
  sourceOrdinal: number;
};

export type ReciprofityProductPriceHistoryPoint = {
  historyRowId: string;
  effectiveDate: string | null;
  description: string | null;
  itemCode: string | null;
  productName: string | null;
  vendorName: string | null;
  asPurchasedPriceAmount: ReciprofityMoney;
  asPurchasedPriceUnit: string | null;
  unitPriceAmount: ReciprofityMoney;
  unitPriceUnit: string | null;
  sourceOrdinal: number;
  productId: string | null;
  productResolution: "exact" | "ambiguous" | "unmatched";
};

export type ReciprofityIngredientPriceHistoryPoint = {
  historyRowId: string;
  effectiveDate: string | null;
  description: string | null;
  sellsForAmount: ReciprofityMoney;
  marginFoodCostPercent: ReciprofityMoney;
  sellingUnit: string | null;
  servingCostAmount: ReciprofityMoney;
  sourceOrdinal: number;
};

export type ReciprofityProduct = {
  productId: string;
  name: string | null;
  vendorName: string | null;
  itemCode: string | null;
  preferred: boolean;
  usedInRecipe: boolean;
  unitsPerPack: string | null;
  unitRaw: string | null;
  packDescription: string | null;
  asPurchasedPriceAmount: ReciprofityMoney;
};

export type ReciprofityIngredient = {
  ingredientId: string;
  name: string;
  category?: string | null;
  categories?: string[];
  currentCostAmount?: ReciprofityMoney;
  unitCostAmount?: ReciprofityMoney;
  unitCostUnit?: string | null;
  sellingUnit?: string | null;
  vendorName?: string | null;
  itemCode?: string | null;
  primaryProductId?: string | null;
  products: ReciprofityProduct[];
};

type ReciprofityComponentBase = {
  lineId: string;
  position: number;
  amountRaw: string | null;
  prep: string | null;
};

export type ReciprofityIngredientComponent = ReciprofityComponentBase & {
  componentType: "ingredient";
  ingredient: ReciprofityIngredient;
};

export type ReciprofityNestedRecipe = ReciprofityRecipeEconomics & {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  tags: ReciprofityRecipeTag[];
  priceHistory: ReciprofityRecipePriceHistoryPoint[];
  components: ReciprofityRecipeComponent[];
};

export type ReciprofityRecipeComponent =
  | ReciprofityIngredientComponent
  | (ReciprofityComponentBase & {
      componentType: "recipe";
      recipe: ReciprofityNestedRecipe;
    });

export type ReciprofityRecipeDetail = ReciprofityNestedRecipe;

export type ReciprofityRecipeDetailResponse = {
  brandKey: "dunn_brothers";
  recipe: ReciprofityRecipeDetail;
};

export type ReciprofityIngredientDetail = ReciprofityIngredient & {
  category: string | null;
  categories: string[];
  currentCostAmount: ReciprofityMoney;
  unitCostAmount: ReciprofityMoney;
  unitCostUnit: string | null;
  sellingUnit: string | null;
  vendorName: string | null;
  itemCode: string | null;
  primaryProductId: string | null;
  priceHistory: ReciprofityIngredientPriceHistoryPoint[];
  productPriceHistory: ReciprofityProductPriceHistoryPoint[];
};

export type ReciprofityIngredientDetailResponse = {
  brandKey: "dunn_brothers";
  ingredient: ReciprofityIngredientDetail;
};

export type ReciprofityProductDetail = ReciprofityProduct & {
  ingredient: {
    ingredientId: string;
    name: string;
  };
  priceHistory: ReciprofityProductPriceHistoryPoint[];
};

export type ReciprofityProductDetailResponse = {
  brandKey: "dunn_brothers";
  product: ReciprofityProductDetail;
};

export type ReciprofityRecipeTagsResponse = {
  brandKey: "dunn_brothers";
  recipeId: string;
  tags: ReciprofityRecipeTag[];
};
