import accepted from "./acceptedRecipeAssumptions.v1.json";
import { workbookPrepVolumeYield } from "./workbookPrepVolumeYield";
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

type RecipeInputAmount = {
  ingredientSourceId?: string | null;
  sourceQuantity?: string | null;
  sourceUnit?: string | null;
  quantity: string | number | null;
  unit: string | null;
  childId?: string | null;
};

function matchesInputs(lines: RecipeInputAmount[], expected: ExpectedInput[]) {
  return (
    lines.length === expected.length &&
    expected.every(
      (input) =>
        lines.filter(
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

/** The bag count belongs to a specific workbook prep and its ingredient rows. */
export function acceptedBagQuantity(
  sourceId: string | null,
  kind: string,
  inputs: RecipeInputAmount[],
) {
  return accepted.quantityRules.find(
    (rule) =>
      rule.prepId === sourceId &&
      kind === "prep" &&
      matchesInputs(inputs, rule.expectedPrepInputs),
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
    brandKey,
    workbookVolumeYield:
      recipe.kind === "prep" &&
      recipe.batchYieldOz == null &&
      recipe.batchYieldFlOz == null
        ? workbookPrepVolumeYield(
            recipe.sourceId,
            recipe.components.map((line) => ({
              ingredientSourceId: line.ingredientSourceId,
              quantity: line.sourceQuantity ?? line.quantity,
              unit: line.sourceUnit ?? line.unit,
            })),
          )
        : null,
    components: recipe.components.map((line) => ({
      ...line,
      evidence: { ...line.evidence },
    })),
  }));
  const graph = new Map(result.map((recipe) => [recipe.id, recipe]));
  for (const recipe of result) {
    const rule = acceptedBagQuantity(
      recipe.sourceId,
      recipe.kind,
      recipe.components,
    );
    if (rule) {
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
          child.kind === "prep" &&
          matchesInputs(child.components, candidate.expectedPrepInputs),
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
