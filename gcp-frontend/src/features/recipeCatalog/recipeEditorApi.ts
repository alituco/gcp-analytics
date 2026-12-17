import { accessFetch } from "@/src/lib/access/client";
import { ApiError, withBase } from "@/src/lib/api/client";
import { notifyPricingChange } from "./pricingRevision";
import type { CatalogRecipeType, RecipeReviewPointer } from "./types";

export type PurchasePortion = {
  ingredientId: string;
  unit: "fl oz" | "ea" | "oz" | "lb";
  quantity: number;
};
export type RecipeLine = {
  targetName?: string;
  portionConfirmationRevision?: string;
  purchasePortion?: PurchasePortion;
  sourceComponentId: string | null;
  ingredientId: string | null;
  subRecipeId: string | null;
  quantity: number | null;
  unit: string | null;
};
export type RecipeDefinition = {
  name: string;
  kind: CatalogRecipeType;
  batchYieldOz: number | null;
  alternativeIngredientId?: string | null;
  batchYieldFlOz?: number | null;
  lines: RecipeLine[];
};
type NamedOption = { id: string; name: string };
export type FixedPortionUnit = "ea" | "fl oz";
export type EditorOptions = {
  ingredients: (NamedOption & { portionUnit?: FixedPortionUnit | null })[];
  menuItems: (NamedOption & { portionUnit: "ea" })[];
  preps: (NamedOption & {
    portionUnit?: "fl oz" | null;
    yieldUnit?: "fl oz";
    batchVolumeFlOz?: number | null;
    batchWeightOz?: number;
  })[];
};
export type RecipeChange = {
  effectiveDate: string;
  recordedAt: string;
  actorEmail: string;
  definition: RecipeDefinition;
  previousDefinition: RecipeDefinition | null;
};
export type EditorState = {
  recipeId: string;
  definition: RecipeDefinition | null;
  revision: string;
  impact: { recipeId: string; name: string }[];
  importedAmounts?: (Pick<
    RecipeLine,
    "sourceComponentId" | "quantity" | "unit"
  > & { bagWeightOz?: number })[];
  history: RecipeChange[];
};
export type ProductMeasurementOption = {
  ingredientId: string;
  productId: string;
  productName: string;
  purchaseUnit: "fl_oz" | "each";
  weightOz: number | null;
};
export type RecipeCostPreview = {
  knownSubtotal: number | null;
  total: number | null;
  pendingCount: number;
  lines: {
    componentId: string;
    name: string;
    knownSubtotal: number | null;
    cost: number | null;
    priceStart: string | null;
    priceEnd: string | null;
    missingReason: string | null;
    portionReview?: RecipeReviewPointer;
    portionReviews?: RecipeReviewPointer[];
    measurementOptions?: ProductMeasurementOption[];
    ingredientPrices?: {
      ingredientId: string;
      name: string;
      priceStart: string | null;
      priceEnd: string | null;
    }[];
  }[];
};

const root = "/api/recipe-catalog/mooyah";

async function editorRequest<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await accessFetch(withBase(root + path), {
    credentials: "include",
    ...options,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const message =
      typeof payload.detail === "string"
        ? payload.detail
        : response.status === 403
          ? "You no longer have permission to edit recipes."
          : response.status === 409
            ? "This recipe has changed. Reload it before saving."
            : "The recipe editor could not complete this request. Please try again.";
    throw new ApiError(message, response.status);
  }
  if (options?.method === "POST" && !path.endsWith("preview"))
    notifyPricingChange();
  return response.json() as Promise<T>;
}

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  signal,
});

export const getRecipeEditorOptions = (date: string, signal?: AbortSignal) =>
  editorRequest<EditorOptions>(
    "/editor/options?effectiveDate=" + encodeURIComponent(date),
    { signal },
  );

export const getRecipeEditorState = (
  id: string,
  date: string,
  signal?: AbortSignal,
) =>
  editorRequest<EditorState>(
    "/recipes/" +
      encodeURIComponent(id) +
      "/editor?effectiveDate=" +
      encodeURIComponent(date),
    { signal },
  );

type RecipeEditInput = {
  effectiveDate: string;
  definition: RecipeDefinition;
  duplicateFromRecipeId?: string;
};

export const previewRecipe = (
  body: RecipeEditInput & { recipeId?: string },
  signal: AbortSignal,
) => editorRequest<RecipeCostPreview>("/editor/preview", post(body, signal));

export const saveProductMeasurement = (
  body: Pick<
    ProductMeasurementOption,
    "ingredientId" | "productId" | "purchaseUnit"
  > & {
    effectiveDate: string;
    weightOz: number;
    expectedWeightOz: number | null;
  },
) => editorRequest<{ saved: true }>("/editor/measurements", post(body));

export type PrepBatchUnit = "oz" | "fl oz";

export const savePortionGroup = (body: {
  flagId: string;
  effectiveDate: string;
  expectedRevision: string;
  quantity: number;
  unit?: PrepBatchUnit;
  workbookReview?: "measurement";
}) => editorRequest<{ saved: true }>("/editor/portion-groups", post(body));

export const saveServingGroup = (body: {
  groupId: string;
  expectedRevision: string;
  memberIds: string[];
  effectiveDate: string;
  quantity: number;
  unit: "ea" | "oz" | "fl oz" | "lb";
  requestId: string;
}) => editorRequest<{ saved: true }>("/editor/serving-groups", post(body));

export const publishRecipe = (
  id: string | null,
  body: RecipeEditInput & {
    expectedRevision: string | null;
    confirmPortionPosition?: number;
    confirmPurchasePortion?: PurchasePortion & { position: number };
    acknowledgedImpactIds: string[];
    requestId: string;
  },
) =>
  editorRequest<{ recipeId: string; revision: string }>(
    id ? "/recipes/" + encodeURIComponent(id) + "/versions" : "/recipes",
    post(body),
  );

export type FlagCostSummary = {
  total: string | number | null;
  knownSubtotal: string | number | null;
  complete: boolean;
};
export type FlagCostRequest = {
  flagId: string;
  expectedRevision: string;
  effectiveDate: string;
  quantity: number;
  unit: string;
  recipeIds: string[];
  groupId?: string;
  memberIds?: string[];
  locationId?: string;
};
export type FlagCostChange = {
  id: string;
  before: FlagCostSummary | null;
  after: FlagCostSummary | null;
};
export const previewFlagCosts = (input: FlagCostRequest, signal: AbortSignal) =>
  editorRequest<{ recipes: FlagCostChange[] }>(
    "/editor/flag-cost-preview",
    post(input, signal),
  );
