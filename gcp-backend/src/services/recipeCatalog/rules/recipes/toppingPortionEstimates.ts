import estimates from "./toppingPortionEstimates.v1.json";
import type { HistoryRecipe } from "../../costing/recipeCostHistory";

type ExpectedInput = {
  ingredientSourceId?: string;
  prepId?: string;
  quantity: string;
  unit: string;
};

function matchesDefinition(
  recipe: HistoryRecipe,
  expected: ExpectedInput[],
  graph: Map<string, HistoryRecipe>,
) {
  return (
    recipe.kind === "prep" &&
    recipe.components.length === expected.length &&
    expected.every(
      (input) =>
        recipe.components.filter((line) => {
          const identityMatches = input.ingredientSourceId
            ? !line.childId &&
              Boolean(line.ingredientId) &&
              line.ingredientSourceId === input.ingredientSourceId
            : !line.ingredientId &&
              Boolean(line.childId) &&
              graph.get(line.childId!)?.sourceId === input.prepId &&
              graph.get(line.childId!)?.kind === "prep";
          return (
            identityMatches &&
            (line.sourceUnit ?? line.unit) === input.unit &&
            line.unit === input.unit &&
            Number(line.quantity) === Number(input.quantity) &&
            Number(line.sourceQuantity ?? line.quantity) ===
              Number(input.quantity)
          );
        }).length === 1,
    )
  );
}

/** Reuse supported portions only for audited source rows, retaining their estimate status. */
export function attachToppingPortionEstimates(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const parent of recipes) {
    if (parent.kind !== "menu") continue;
    for (const rule of estimates.rules) {
      if (!rule.parentIds.includes(parent.sourceId)) continue;
      const lines = parent.components.filter(
        (line) =>
          line.childId && graph.get(line.childId)?.sourceId === rule.prepId,
      );
      if (lines.length !== 1) continue;
      const line = lines[0];
      const existing = line.evidence?.estimatedServingAllocation;
      const fraction =
        Number(rule.allocationNumerator) / Number(rule.allocationDenominator);
      const retained = rule.keepForCosting === true;
      const sameCalculation =
        retained &&
        existing?.ruleId === rule.id &&
        existing.version === estimates.version &&
        existing.displayUnit === rule.displayUnit &&
        Number(existing.displayQuantity) === Number(rule.displayQuantity) &&
        Number(line.evidence?.allocationFraction) === fraction;
      if (
        line.ingredientId ||
        line.portionConfirmed ||
        line.evidence?.opsConfirmedAllocation ||
        line.evidence?.acceptedAllocation ||
        ((existing || line.evidence?.allocationFraction !== undefined) &&
          !sameCalculation) ||
        (line.sourceUnit ?? line.unit) !== rule.sourceRecipeUnit ||
        line.unit !== rule.sourceRecipeUnit ||
        Number(line.quantity) !== Number(rule.sourceRecipeQuantity) ||
        Number(line.sourceQuantity ?? line.quantity) !==
          Number(rule.sourceRecipeQuantity)
      )
        continue;
      const prep = graph.get(line.childId!)!;
      if (!matchesDefinition(prep, rule.expectedPrepInputs, graph)) continue;
      const dependenciesMatch = rule.requiredAllocations.every((dependency) => {
        const nestedLines = prep.components.filter(
          (component) =>
            component.childId &&
            graph.get(component.childId)?.sourceId === dependency.prepId,
        );
        if (nestedLines.length !== 1) return false;
        const nestedLine = nestedLines[0];
        const nested = graph.get(nestedLine.childId!)!;
        return (
          nestedLine.evidence?.allocationFraction === undefined &&
          !nestedLine.evidence?.opsConfirmedAllocation &&
          nestedLine.evidence?.acceptedAllocation?.id === dependency.ruleId &&
          matchesDefinition(nested, dependency.expectedPrepInputs, graph)
        );
      });
      if (!dependenciesMatch) continue;
      if (retained) line.calculatedForCosting = true;
      line.evidence = {
        ...line.evidence,
        allocationFraction: String(fraction),
        assumptionLabel: rule.assumption,
        estimatedServingAllocation: {
          ruleId: rule.id,
          version: estimates.version,
          ...estimates.provenance,
          sourceRefs: rule.sourceRefs,
          ...("referenceAcceptedAt" in rule
            ? {
                referenceAcceptedAt: rule.referenceAcceptedAt,
                referenceScope: rule.referenceScope,
              }
            : {}),
          sourceRecipeQuantity: rule.sourceRecipeQuantity,
          sourceRecipeUnit: rule.sourceRecipeUnit,
          allocationNumerator: rule.allocationNumerator,
          allocationDenominator: rule.allocationDenominator,
          displayQuantity: rule.displayQuantity,
          displayUnit: rule.displayUnit,
          assumption: rule.assumption,
        },
      };
      if ("baseMixOnly" in rule && rule.baseMixOnly === true)
        parent.evidence = { ...parent.evidence, baseMixOnly: true };
    }
  }
  return recipes;
}
