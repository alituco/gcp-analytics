export type CatalogRecipeType = "menu" | "prep" | "recipe";

export type CatalogCostLocation = { locationId: string; name: string };

export type CatalogCostSummary = {
  runId: string;
  status: "good_estimate" | "needs_information";
  complete: boolean;
  total: string | null;
  knownSubtotal: string | null;
  scope: "menu_inputs" | "prep_batch";
  purchaseStart: string | null;
  purchaseEnd: string | null;
  assumptionBased?: boolean;
  baseMixOnly?: boolean;
  appliedAssumptionIds?: string[];
  year?: number | null;
  storeId?: string | null;
  basis?: string;
  asOf?: string | null;
  sourceStart?: string | null;
  sourceEnd?: string | null;
};

export type RecipeReviewPointer = {
  recipeId: string;
  componentId: string;
  flagId?: string;
  yieldUnit?: "oz" | "fl oz";
};

export type CatalogCostLine = {
  portionReview?: RecipeReviewPointer;
  portionReviews?: RecipeReviewPointer[];
  componentId: string | null;
  sourcePosition: number | null;
  sourceId?: string | null;
  inputName: string;
  quantity: string | null;
  unit: string | null;
  cost: string | null;
  knownSubtotal?: string | null;
  supplier: string | null;
  sku: string | null;
  productName: string | null;
  productSkus?: string[];
  productNames?: string[];
  products?: CatalogLinkedProduct[];
  assumptions: string[];
  issues: string[];
  assumptionBased?: boolean;
  baseMixOnly?: boolean;
  appliedAssumptionIds?: string[];
};

export type CatalogRecipeCost = CatalogCostSummary & {
  lines: CatalogCostLine[];
  assumptions: string[];
  issues: string[];
  operationsApproval: "Pending";
};

export type CatalogRecipeSummary = {
  effectiveFrom?: string;
  nextEffectiveDate?: string;
  recipeId: string;
  sourceId: string;
  name: string;
  recipeType: CatalogRecipeType;
  category: string | null;
  componentCount: number;
  componentCountPending?: boolean;
  cost?: CatalogCostSummary | null;
};

export type CatalogSource = {
  system: string;
  fileName: string | null;
  importedAt: string | null;
};

export type CatalogIngredient = {
  ingredientId: string;
  sourceId: string;
  name: string;
  category: string | null;
  baseUnit: string | null;
  products?: CatalogProduct[];
};

export type CatalogLinkedProduct = {
  reviewDecision?: CatalogProductMatchReviewDecision;
  matchKind?: string | null;
  costingPack?: string | null;
  conversionReason?: string | null;
  productId: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
};

export type CatalogProduct = CatalogLinkedProduct & {
  mappingStatus: "accepted" | "source_match" | "needs_review";
};

export type CatalogPurchasePriceSeries = {
  reviewDecision?: CatalogProductMatchReviewDecision;
  matchKind?: string | null;
  costingPack?: string | null;
  conversionReason?: string | null;
  productId?: string;
  sku?: string;
  ingredientId?: string;
  ingredientName?: string;
  mappingStatus?: CatalogProduct["mappingStatus"];
  id: string;
  label: string;
  pack: string;
  supplier: string;
  dc: string;
  scope: "all_stores";
  unit: "USD / case";
  points: {
    date: string;
    price: string;
    totalSpend: string;
    totalCases: string;
    storeCount: number;
    observationCount: number;
    stores?: {
      storeId: string;
      totalSpend: string;
      totalCases: string;
      observationCount: number;
    }[];
  }[];
};

export type CatalogPriceHistoryMetadata = {
  year: number | null;
  scope: "all_stores";
  aggregation: "case_weighted_daily_average";
  sourceFile: string | null;
  sourceFiles?: string[];
  sourceStart: string | null;
  sourceEnd: string | null;
  matchedObservationCount: number;
  excludedObservationCount: number;
  exclusions: Record<string, number>;
};

export type CatalogProductDetail = CatalogLinkedProduct & {
  ingredients: {
    ingredientId: string;
    sourceId: string;
    name: string;
    mappingStatus: CatalogProduct["mappingStatus"];
    reviewDecision?: CatalogProductMatchReviewDecision;
  }[];
  priceHistory: CatalogPurchasePriceSeries[];
  priceHistoryMetadata?: CatalogPriceHistoryMetadata;
};

export type CatalogProductResponse = {
  brandKey: "mooyah";
  product: CatalogProductDetail;
};

export type CatalogComponent = {
  componentId: string;
  position: number;
  componentType: "ingredient" | "recipe";
  quantity: string | null;
  unit: string | null;
  ingredient?: CatalogIngredient;
  recipe?: Pick<
    CatalogRecipeSummary,
    "recipeId" | "sourceId" | "name" | "recipeType" | "cost"
  >;
};

export type CatalogRecipe = CatalogRecipeSummary & {
  currentCosts?: CatalogRecipeCostHistory | null;
  batchYieldOz?: number | null;
  batchYieldFlOz?: number | null;
  cost?: CatalogRecipeCost | null;
  source: CatalogSource;
  components: CatalogComponent[];
};

export type CatalogIngredientDetail = CatalogIngredient & {
  priceHistory?: CatalogPurchasePriceSeries[];
  priceHistoryMetadata?: CatalogPriceHistoryMetadata;
  source: CatalogSource;
  usedIn: Pick<
    CatalogRecipeSummary,
    "recipeId" | "sourceId" | "name" | "recipeType"
  >[];
};

export type CatalogRecipeListResponse = {
  canEdit?: boolean;
  brandKey: "mooyah";
  total: number;
  recipes: CatalogRecipeSummary[];
  costLocations?: CatalogCostLocation[];
  selectedLocationId?: string | null;
};

export type CatalogRecipeResponse = {
  canViewSales?: boolean;
  canEdit?: boolean;
  brandKey: "mooyah";
  recipe: CatalogRecipe;
};

export type CatalogIngredientResponse = {
  brandKey: "mooyah";
  ingredient: CatalogIngredientDetail;
};

export type CatalogHistoricalCost = {
  fountainEstimates?: {
    name: string;
    flavors: { name: string; share: number }[];
  }[];
  prepCostSource?: "House-made" | "Purchased" | "Incomplete";
  assumptions?: string[];
  opsConfirmations?: string[];
  month: string;
  asOf: string;
  total: number | null;
  knownSubtotal: number | null;
  complete: boolean;
  pricedInputs: number;
  requiredInputs: number;
  storeCount: number;
  missing: string[];
  lines: {
    componentId: string;
    ingredientId: string;
    name: string;
    quantity: number;
    unit: string;
    unitPrice: number | null;
    purchasedForRecipeId?: string;
    cost: number | null;
    priceStart?: string | null;
    priceEnd?: string | null;
    carriedForward?: boolean;
    assumptions?: string[];
    opsConfirmations?: string[];
  }[];
  componentCosts: {
    fountainScale?: number;
    portionReview?: RecipeReviewPointer;
    portionReviews?: RecipeReviewPointer[];
    recipeQuantity?: string | null;
    recipeUnit?: string | null;
    missingReason?: string | null;
    componentId: string;
    cost: number | null;
    knownSubtotal: number | null;
    complete: boolean;
    assumptions?: string[];
    opsConfirmations?: string[];
  }[];
};

// The chart only needs monthly totals and purchase evidence. The current
// summary still supplies ingredient lines and measurement details.
export type CatalogChartMonth = Pick<
  CatalogHistoricalCost,
  | "month"
  | "asOf"
  | "total"
  | "knownSubtotal"
  | "complete"
  | "pricedInputs"
  | "missing"
  | "opsConfirmations"
> & {
  priceStart?: string | null;
  priceEnd?: string | null;
  carriedForward?: boolean;
};

export type CatalogRecipeCostHistory = {
  definitionDate?: string;
  year: number | null;
  basis: "latest_available_purchase_prices";
  asOf?: string | null;
  sourceStart?: string | null;
  sourceEnd?: string | null;
  scope: "prep_batch" | "listed_recipe_inputs";
  sourceLoaded: boolean;
  servingEstimate?: {
    quantity: string;
    unit: string;
    includesRefills: boolean;
    label: "Ops estimate" | "Portion estimate";
    note: string;
  } | null;
  assumptions: string[];
  opsConfirmations?: string[];
  costLocations?: { locationId: string; name: string }[];
  selectedLocationId?: string | null;
  stores: string[];
  histories: {
    storeId: string | null;
    summary: CatalogHistoricalCost;
    months: (CatalogChartMonth | CatalogHistoricalCost)[];
  }[];
};

export type CatalogProductMatchReviewDecision = "good" | "bad" | "unsure";

export type CatalogProductMatchReview = {
  decision: CatalogProductMatchReviewDecision | null;
  notes: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  version: number;
};

export type CatalogProductMatchReviewEvent = {
  decision: CatalogProductMatchReviewDecision;
  notes: string;
  reviewedAt: string;
  reviewedBy: string;
  version: number;
};

export type CatalogProductMatch = {
  productId: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  mappingStatus: CatalogProduct["mappingStatus"];
  matchKind: string | null;
  matchReason: string;
  sourceRefs: {
    fileName: string;
    row?: number;
    label?: string;
    url?: string;
    reference?: string;
  }[];
  purchaseEvidence?: {
    description?: string | null;
    manufacturer?: string | null;
    brand?: string | null;
    pack?: string | null;
    lastPurchase?: string | null;
    examples?: {
      sourceFile: string;
      sourceRow: number | null;
      date: string | null;
      store: string | null;
      description: string | null;
      pack: string | null;
      manufacturer: string | null;
      brand: string | null;
    }[];
  } | null;
  review: CatalogProductMatchReview;
  history: CatalogProductMatchReviewEvent[];
};

export type CatalogProductMatchIngredient = {
  ingredientId: string;
  sourceId: string;
  name: string;
  baseUnit: string | null;
  recipeCount: number;
  products: CatalogProductMatch[];
};

export type CatalogProductMatchListResponse = {
  brandKey: string;
  canReview: boolean;
  summary: {
    ingredients: number;
    links: number;
    good: number;
    bad: number;
    unsure: number;
    unreviewed: number;
    equivalent: number;
  };
  ingredients: CatalogProductMatchIngredient[];
};

export type CatalogProductMatchSaveResponse = {
  ingredientId: string;
  productId: string;
  review: CatalogProductMatchReview;
  history: CatalogProductMatchReviewEvent[];
  affectedRecipeCount: number;
};
