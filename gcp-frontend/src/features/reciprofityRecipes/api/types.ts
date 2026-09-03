export type ReciprofityMoney = string | number | null;

export type ReciprofityRecipeSummary = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  componentCount: number;
};

export type ReciprofityRecipeListResponse = {
  brandKey: "dunn_brothers";
  total: number;
  recipes: ReciprofityRecipeSummary[];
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

export type ReciprofityNestedRecipe = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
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
