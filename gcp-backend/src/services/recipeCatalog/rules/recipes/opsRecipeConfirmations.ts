import confirmations from "./opsRecipeConfirmations.v1.json";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";

/** Apply answers to the exact source rows reviewed by Ops; pan units remain unresolved elsewhere. */
export function attachOpsRecipeConfirmations(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const recipe of recipes) {
    for (const line of recipe.components) {
      if (!line.childId || line.ingredientId) continue;
      const child = graph.get(line.childId);
      if (
        !child ||
        child.kind !== "prep" ||
        recipe.components.filter((component) => component.childId === child.id)
          .length !== 1
      )
        continue;
      const rule = confirmations.portionRules.find(
        (candidate) =>
          recipe.kind === "menu" &&
          recipe.sourceId === candidate.parentId &&
          child.sourceId === candidate.prepId &&
          (line.sourceUnit ?? line.unit) === candidate.sourceRecipeUnit &&
          Number(line.sourceQuantity ?? line.quantity) ===
            Number(candidate.sourceRecipeQuantity) &&
          child.components.length === candidate.expectedPrepInputs.length &&
          candidate.expectedPrepInputs.every(
            (input) =>
              child.components.filter(
                (component) =>
                  !component.childId &&
                  component.ingredientSourceId === input.ingredientSourceId &&
                  (component.sourceUnit ?? component.unit) === input.unit &&
                  Number(component.sourceQuantity ?? component.quantity) ===
                    Number(input.quantity),
              ).length === 1,
          ),
      );
      if (!rule) continue;
      line.evidence = {
        ...line.evidence,
        allocationFraction: String(
          Number(rule.allocationNumerator) / Number(rule.allocationDenominator),
        ),
        opsConfirmedAllocation: {
          ruleId: rule.id,
          version: confirmations.version,
          ...confirmations.provenance,
          sourceRecipeQuantity: rule.sourceRecipeQuantity,
          sourceRecipeUnit: rule.sourceRecipeUnit,
          allocationNumerator: rule.allocationNumerator,
          allocationDenominator: rule.allocationDenominator,
          confirmation: rule.confirmation,
          displayQuantity: rule.displayQuantity,
          displayUnit: rule.displayUnit,
        },
      };
    }
  }
  return recipes;
}
