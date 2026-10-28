import estimates from "./panPortionEstimates.v1.json";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";

/** Reuse the authorized serving-label ratio; this is not a pan-capacity measurement. */
export function attachPanPortionEstimates(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const parent of recipes) {
    if (parent.kind !== "menu") continue;
    for (const rule of estimates.rules) {
      if (!rule.parentIds.includes(parent.sourceId)) continue;
      const matching = parent.components.filter(
        (line) =>
          line.childId && graph.get(line.childId)?.sourceId === rule.prepId,
      );
      if (matching.length !== 1) continue;
      const line = matching[0];
      const child = graph.get(line.childId!)!;
      const sourceQuantity = line.sourceQuantity ?? line.quantity;
      const sourceUnit = line.sourceUnit ?? line.unit;
      const quantity = Number(sourceQuantity);
      if (
        line.ingredientId ||
        line.evidence?.opsConfirmedAllocation ||
        sourceQuantity === "" ||
        sourceQuantity == null ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        Number(line.quantity) !== quantity ||
        sourceUnit !== rule.sourceRecipeUnit ||
        line.unit !== sourceUnit ||
        child.kind !== "prep" ||
        child.components.length !== rule.expectedPrepInputs.length ||
        !rule.expectedPrepInputs.every(
          (input) =>
            child.components.filter(
              (component) =>
                !component.childId &&
                Boolean(component.ingredientId) &&
                component.ingredientSourceId === input.ingredientSourceId &&
                (component.sourceUnit ?? component.unit) === input.unit &&
                component.unit === input.unit &&
                Number(component.sourceQuantity ?? component.quantity) ===
                  Number(input.quantity) &&
                Number(component.quantity) === Number(input.quantity),
            ).length === 1,
        )
      )
        continue;
      const previous = line.evidence ?? {};
      const previousDecisions = [
        previous.estimatedServingAllocation,
        previous.acceptedAllocation,
      ].filter((decision): decision is NonNullable<typeof decision> =>
        Boolean(decision),
      );
      const previousId =
        previous.estimatedServingAllocation?.ruleId ??
        previous.acceptedAllocation?.ruleId ??
        previous.acceptedAllocation?.id;
      if (
        previousDecisions.some((decision) => {
          const id = decision.ruleId ?? decision.id;
          return (
            !id || (id !== rule.id && !rule.supersedesRuleIds.includes(id))
          );
        }) ||
        (previous.allocationFraction !== undefined && !previousDecisions.length)
      )
        continue;
      const portionOz = quantity * Number(rule.weightOzPerRecipeUnit);
      const batchOz = Number(rule.nominalBatchInputWeightOz);
      const fraction = portionOz / batchOz;
      const conversionMath = `${sourceQuantity} × ${rule.weightOzPerRecipeUnit} oz = ${portionOz} oz`;
      const assumption = `Assumption — Ops pending: ${conversionMath}. Reuse the Ops onion-string serving-label ratio for ${child.name}; allocate ${portionOz}/${batchOz} of the listed prep, including seasoning. No extra cooking-loss allowance.`;
      const { acceptedAllocation, estimatedServingAllocation, ...retained } =
        previous;
      line.evidence = {
        ...retained,
        assumptionBased: true,
        assumptionLabel: assumption,
        allocationFraction: String(fraction),
        supersededAllocation:
          previousId === rule.id
            ? previous.supersededAllocation
            : {
                ruleId: previousId ?? null,
                acceptedAllocation: acceptedAllocation ?? null,
                estimatedServingAllocation: estimatedServingAllocation ?? null,
                allocationFraction: previous.allocationFraction ?? null,
                reason:
                  "Replaced by the user-authorized shared pan serving-label ratio on 2026-10-26",
              },
        estimatedServingAllocation: {
          ruleId: rule.id,
          version: estimates.version,
          ...estimates.provenance,
          reference: estimates.reference,
          sourceRefs: [
            estimates.reference.sourceRef,
            "gcp-backend/src/services/recipeCatalog/rules/recipes/panPortionEstimates.v1.json",
          ],
          sourceRecipeQuantity: String(sourceQuantity),
          sourceRecipeUnit: sourceUnit,
          weightOzPerRecipeUnit: rule.weightOzPerRecipeUnit,
          nominalBatchInputWeightOz: rule.nominalBatchInputWeightOz,
          allocationNumerator: String(portionOz),
          allocationDenominator: rule.nominalBatchInputWeightOz,
          displayQuantity: String(portionOz),
          displayUnit: "oz",
          conversionMath,
          allocationMath: `${portionOz} oz / ${batchOz} oz = ${fraction} of prep`,
          supersedesRuleIds: rule.supersedesRuleIds,
          assumption,
          assumptions: estimates.assumptions,
        },
      };
    }
  }
  return recipes;
}
