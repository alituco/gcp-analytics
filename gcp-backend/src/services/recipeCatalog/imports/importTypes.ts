export type CatalogKind = "recipe" | "ingredient" | "component";
export type SourceData = Record<string, unknown>;

export type CatalogRecipe = {
  externalId: string;
  kind: "menu" | "prep" | "recipe";
  name: string;
  category: string | null;
  description: string | null;
  sourceData: SourceData;
};

export type CatalogIngredient = {
  externalId: string;
  name: string;
  category: string | null;
  baseUnit: string | null;
  sourceData: SourceData;
};

export type CatalogComponent = {
  externalId: string;
  recipeExternalId: string;
  position: number;
  sourceOrdinal: number;
  targetKind: "recipe" | "ingredient";
  targetExternalId: string;
  quantity: string | null;
  quantityRaw: string | null;
  unitRaw: string | null;
  sourceData: SourceData;
};

export type CatalogSnapshot = {
  brandKey: string;
  sourceSystem: string;
  sourceFiles: SourceData[];
  recipes: CatalogRecipe[];
  ingredients: CatalogIngredient[];
  components: CatalogComponent[];
  metadata: SourceData;
};

export type CatalogImportResult = {
  brandKey: string;
  sourceSystem: string;
  importId: string;
  contentSha256: string;
  recipes: number;
  menuRecipes: number;
  prepRecipes: number;
  ingredients: number;
  components: number;
  status: "validated" | "loaded" | "already_loaded";
};
