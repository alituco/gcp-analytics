import type { RecipeSalesResult } from "./recipeSalesTypes";

// Defaults select the loaded Rockwall receipt window, never a fixed result.
export const DEFAULT_RECIPE_SALES_FILTERS = {
  salesStoreId: "402",
  startDate: "2026-03-01",
  endDate: "2026-10-19",
};

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function salesDateError(start: string, end: string): string | null {
  if (!isDate(start) || !isDate(end))
    return "Choose a valid start and end date.";
  if (start > end) return "Start date must be on or before end date.";
  return null;
}

export function salesMoney(value: number | null | undefined) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function salesPercent(value: number | null | undefined) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : `${value.toFixed(1)}%`;
}

export function ingredientMarginPerItem(sales: RecipeSalesResult) {
  return sales.priced.signedUnits > 0 &&
    sales.priced.estimatedIngredientMargin != null
    ? sales.priced.estimatedIngredientMargin / sales.priced.signedUnits
    : null;
}

export function breakdownCostPerItem(knownCost: number | null, units: number) {
  return knownCost !== null && units > 0 ? knownCost / units : null;
}

export function salesGapLabel(reason: string) {
  const labels: Record<string, string> = {
    "Root mapping unavailable or stale": "Recipe match needs checking",
    "Recipe ingredients are not fully priced":
      "An ingredient or portion is missing",
    "Selected side/drink is unmapped or unpriced":
      "A side or drink cost is missing",
    "Selected replacement is unmapped or unpriced":
      "A selected side or drink needs checking",
    "Included default definition or price needs review":
      "An included side or drink needs checking",
    "Choice quantities do not cover the included default":
      "Recorded side or drink amounts need checking",
    "Combo side not observed": "Side choice was not recorded",
    "Combo drink not observed": "Drink choice was not recorded",
    root_recipe_unmapped_or_held: "Recipe match needs checking",
    root_recipe_inputs_incomplete: "An ingredient or portion is missing",
    root_recipe_cost_unavailable: "Recipe cost is missing",
    selected_choice_unmapped_or_unpriced: "A side or drink cost is missing",
    choice_unmapped_or_unpriced_default_retained:
      "A selected side or drink needs checking",
    included_default_cost_unavailable:
      "An included side or drink cost is missing",
    combo_side_not_observed: "Side choice was not recorded",
    combo_drink_not_observed: "Drink choice was not recorded",
  };
  return labels[reason] ?? "A recipe, portion or selection needs checking";
}
