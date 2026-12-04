import { MOOYAH_RECIPE_COST_BASIS } from "./costBasis";
import type {
  CatalogComponent,
  CatalogHistoricalCost,
  CatalogRecipeCostHistory,
  CatalogRecipeSummary,
} from "./types";

/** A child batch is context, never the cost of an unresolved parent serving. */
export function nestedPrepBatchReference(
  component: CatalogComponent,
  componentCost: CatalogHistoricalCost["componentCosts"][number] | undefined,
  child:
    | Pick<CatalogRecipeSummary, "recipeId" | "recipeType" | "cost">
    | undefined,
  history: CatalogRecipeCostHistory | null,
  storeId: string | null,
): number | null {
  const cost = child?.cost;
  if (
    storeId !== null ||
    component.componentType !== "recipe" ||
    component.recipe?.recipeType !== "prep" ||
    component.recipe.recipeId !== child?.recipeId ||
    child?.recipeType !== "prep" ||
    componentCost?.complete !== false ||
    componentCost.missingReason !== "Portion conversion needed" ||
    !history?.asOf ||
    cost?.storeId !== null ||
    cost.scope !== "prep_batch" ||
    cost.basis !== MOOYAH_RECIPE_COST_BASIS.basis ||
    cost.asOf !== history.asOf ||
    !cost.complete ||
    cost.total === null ||
    cost.total.trim() === ""
  )
    return null;
  const amount = Number(cost.total);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

export function recipeHistoryUnavailableMessage(
  history: CatalogRecipeCostHistory,
  storeId: string | null,
): string {
  if (!history.sourceLoaded) return "Purchase history has not been loaded yet.";
  const summary = history.histories.find(
    (entry) => entry.storeId === storeId,
  )?.summary;
  if (!summary) return "Full recipe history unavailable for this store.";
  const missing = summary.componentCosts.filter(
    (component) => !component.complete,
  );
  const hasConversion = missing.some(
    (component) =>
      component.portionReview ||
      component.missingReason === "Portion conversion needed",
  );
  const hasPrice = missing.some((component) =>
    /^No linked .*purchase price$|^No linked purchase price$/.test(
      component.missingReason ?? "",
    ),
  );
  if (hasConversion && hasPrice)
    return "Full recipe history unavailable: some purchase prices and serving or yield conversions are still missing.";
  if (hasConversion)
    return "Full recipe history unavailable: serving amounts or prep yields still need confirmation.";
  if (hasPrice)
    return "Full recipe history unavailable: some linked purchase prices are missing.";
  return "Full recipe history unavailable: some recipe inputs still need pricing or conversion information.";
}
