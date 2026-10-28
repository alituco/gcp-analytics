import accepted from "./acceptedRecipeAssumptions.v1.json";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";
import { attachOpsRecipeConfirmations } from "./opsRecipeConfirmations";
import { attachTractorServingEstimate } from "../drinks/tractorServingEstimate";
import { attachToppingPortionEstimates } from "./toppingPortionEstimates";
import { attachAcceptedRecipeUnitEstimates } from "./acceptedRecipeUnitEstimates";
import { attachFountainDrinkContentLinks } from "../drinks/fountainDrinkContentLinks";
import { attachPanPortionEstimates } from "./panPortionEstimates";
import { attachSourceWholePrepAllocations } from "./sourceWholePrepAllocations";

type ExpectedInput = {
  ingredientSourceId: string;
  quantity: string;
  unit: string;
};

/** A saved portion rule is valid only for the same named prep and full input definition. */
function matchesDefinition(recipe: HistoryRecipe, expected: ExpectedInput[]) {
  return (
    recipe.kind === "prep" &&
    recipe.components.length === expected.length &&
    expected.every(
      (input) =>
        recipe.components.filter(
          (line) =>
            !line.childId &&
            line.ingredientSourceId === input.ingredientSourceId &&
            (line.sourceUnit ?? line.unit) === input.unit &&
            Number(line.sourceQuantity ?? line.quantity) ===
              Number(input.quantity),
        ).length === 1,
    )
  );
}

function provenance(ruleId: string) {
  return {
    version: accepted.version,
    sourceFile: accepted.sourceFile,
    sourceSha256: accepted.sourceSha256,
    ruleId,
    operationsApproval: "Pending",
  };
}

/** Accepted definition assumptions are independent of the availability of a cost snapshot at store 141. */
export function attachAcceptedRecipeAssumptions(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const result = recipes.map((recipe) => ({
    ...recipe,
    components: recipe.components.map((line) => ({
      ...line,
      evidence: { ...line.evidence },
    })),
  }));
  const graph = new Map(result.map((recipe) => [recipe.id, recipe]));
  for (const recipe of result) {
    for (const rule of accepted.quantityRules) {
      if (
        recipe.sourceId !== rule.prepId ||
        !matchesDefinition(recipe, rule.expectedPrepInputs)
      )
        continue;
      const line = recipe.components.find(
        (component) => component.ingredientSourceId === rule.ingredientId,
      )!;
      // Never reinterpret a changed source quantity or a different ingredient.
      line.quantity = rule.inferredQuantity;
      line.evidence = {
        ...line.evidence,
        assumptionBased: true,
        assumptionLabel: `${rule.description} (Ops pending)`,
        acceptedQuantity: { ...rule, ...provenance(rule.id) },
      };
    }
    for (const line of recipe.components) {
      if (!line.childId) continue;
      const child = graph.get(line.childId);
      if (!child) continue;
      const rule = accepted.portionRules.find(
        (candidate) =>
          candidate.prepId === child.sourceId &&
          candidate.sourceRecipeUnit === line.unit &&
          matchesDefinition(child, candidate.expectedPrepInputs),
      );
      if (!rule) continue;
      line.evidence = {
        ...line.evidence,
        assumptionBased: true,
        acceptedAllocation: { ...rule, ...provenance(rule.id) },
      };
    }
  }
  return attachFountainDrinkContentLinks(
    brandKey,
    attachSourceWholePrepAllocations(
      brandKey,
      attachPanPortionEstimates(
        brandKey,
        attachToppingPortionEstimates(
          brandKey,
          attachTractorServingEstimate(
            brandKey,
            attachAcceptedRecipeUnitEstimates(
              brandKey,
              attachOpsRecipeConfirmations(brandKey, result),
            ),
          ),
        ),
      ),
    ),
  );
}
