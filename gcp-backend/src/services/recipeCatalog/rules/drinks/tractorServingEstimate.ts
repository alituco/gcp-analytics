import estimate from "./tractorServingEstimate.v1.json";
import {
  attachSharedTractorPolicy,
  allocationAvailable,
} from "./sharedTractorPolicy";
export {
  hasMatchingFountainDefinition,
  tractorPolicyDependencySourcePairs,
} from "./sharedTractorPolicy";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";

/** Allocate reviewed flavor batches to exact Tractor drink definitions. */
export function attachTractorServingEstimate(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const rules = [estimate.rule, ...estimate.additionalRules];
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const recipe of recipes) {
    for (const line of recipe.components) delete line.calculatedForCosting;
  }
  for (const parent of recipes) {
    const rule = rules.find((candidate) =>
      candidate.parents.some(
        (target) =>
          target.id === parent.sourceId && target.kind === parent.kind,
      ),
    );
    if (!rule || parent.components.length !== rule.flavors.length) continue;
    const matches = rule.flavors.map((flavor) => {
      const batch = estimate.batches.find(
        (candidate) => candidate.prepId === flavor.prepId,
      );
      if (!batch) return null;
      const lines = parent.components.filter(
        (line) =>
          !line.ingredientId &&
          line.childId &&
          graph.get(line.childId)?.sourceId === flavor.prepId &&
          (line.sourceUnit ?? line.unit) === rule.sourceRecipeUnit &&
          Number(line.sourceQuantity ?? line.quantity) ===
            Number(flavor.sourceRecipeQuantity) &&
          line.unit === rule.sourceRecipeUnit &&
          Number(line.quantity) === Number(flavor.sourceRecipeQuantity),
      );
      if (lines.length !== 1 || !allocationAvailable(lines[0], rule.id))
        return null;
      const line = lines[0],
        child = graph.get(line.childId!)!;
      if (
        child.kind !== "prep" ||
        child.components.length !== batch.expectedPrepInputs.length ||
        !batch.expectedPrepInputs.every(
          (input) =>
            child.components.filter(
              (component) =>
                !component.childId &&
                component.ingredientId &&
                component.ingredientSourceId === input.ingredientSourceId &&
                (component.sourceUnit ?? component.unit) === input.unit &&
                Number(component.sourceQuantity ?? component.quantity) ===
                  Number(input.quantity) &&
                Number(component.quantity) === Number(input.quantity) &&
                component.unit ===
                  ("effectiveUnit" in input ? input.effectiveUnit : input.unit),
            ).length === 1,
        )
      )
        return null;
      return { flavor, batch, line };
    });
    // Apply a portion rule only when the complete flavor definition matches.
    if (matches.some((match) => !match)) continue;
    parent.evidence = {
      ...parent.evidence,
      servingEstimate: {
        quantity: rule.servingFlOz,
        unit: "fl oz",
        includesRefills: rule.includesRefills,
        label: rule.label,
        note: rule.note,
      },
    };
    for (const match of matches) {
      const { flavor, batch, line } = match!;
      const provenance = {
        ...estimate.provenance,
        ...("provenance" in rule &&
        rule.provenance &&
        typeof rule.provenance === "object"
          ? rule.provenance
          : {}),
      };
      line.calculatedForCosting = true;
      line.evidence = {
        ...line.evidence,
        allocationFraction: String(
          Number(flavor.servingFlOz) / Number(estimate.preparedBatchFlOz),
        ),
        assumptionLabel: rule.assumption,
        ...(batch.confirmation
          ? {
              opsConfirmedAllocation: {
                ruleId: rule.id,
                version: estimate.version,
                ...estimate.provenance,
                operationsApproval:
                  "Confirmed for the specific portion or yield only",
                confirmedBatchFlOz: estimate.preparedBatchFlOz,
                confirmation: batch.confirmation,
              },
            }
          : {}),
        estimatedServingAllocation: {
          ruleId: rule.id,
          version: estimate.version,
          ...provenance,
          operationsApproval: "Estimate; Operations review pending",
          sourceRecipeQuantity: flavor.sourceRecipeQuantity,
          sourceRecipeUnit: rule.sourceRecipeUnit,
          totalServingFlOz: rule.servingFlOz,
          sourceFlavorTotal: rule.sourceTotal,
          servingFlOz: flavor.servingFlOz,
          batchFlOz: estimate.preparedBatchFlOz,
          batchSource: batch.batchSource ?? "Ops confirmed",
          ...("alternativeServingFlOz" in rule
            ? { alternativeServingFlOz: rule.alternativeServingFlOz }
            : {}),
          displayQuantity: flavor.servingFlOz,
          displayUnit: "fl oz",
          assumption: rule.assumption,
        },
      };
    }
  }
  return attachSharedTractorPolicy(brandKey, recipes);
}
