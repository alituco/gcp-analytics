import estimates from "./acceptedRecipeUnitEstimates.v1.json";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";

/** Replay approved ingredient-unit interpretations without changing raw source labels. */
export function attachAcceptedRecipeUnitEstimates(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  for (const recipe of recipes) {
    const rule = estimates.rules.find(
      (candidate) =>
        candidate.recipeId === recipe.sourceId &&
        candidate.kind === recipe.kind,
    );
    if (!rule || recipe.components.length !== 1) continue;
    const line = recipe.components[0];
    if (
      !line.ingredientId ||
      line.childId ||
      line.ingredientSourceId !== rule.ingredientId ||
      (line.sourceUnit ?? line.unit) !== rule.sourceUnit ||
      Number(line.sourceQuantity ?? line.quantity) !== Number(rule.quantity) ||
      Number(line.quantity) !== Number(rule.quantity) ||
      ![rule.sourceUnit, rule.unit].includes(line.unit ?? "")
    )
      continue;
    line.sourceUnit ??= line.unit;
    line.sourceQuantity ??= line.quantity;
    line.unit = rule.unit;
    line.evidence = {
      ...line.evidence,
      assumptionBased: true,
      assumptionLabel: rule.assumption,
      acceptedQuantity: {
        ...rule,
        version: estimates.version,
        sourceFile: estimates.sourceFile,
        operationsApproval: estimates.operationsApproval,
      },
    };
  }
  return recipes;
}
