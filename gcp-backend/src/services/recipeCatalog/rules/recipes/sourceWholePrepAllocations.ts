import allocations from "./sourceWholePrepAllocations.v1.json";
import type {
  HistoryComponent,
  HistoryRecipe,
} from "../../costing/recipeCostHistory";

type Rule = (typeof allocations.rules)[number];

function hasParentAllocation(parent: HistoryRecipe, prepId: string) {
  const existing = [
    ...(Array.isArray(parent.evidence?.portionInferences)
      ? parent.evidence!.portionInferences
      : []),
    parent.evidence?.inferredPortion,
  ].filter((saved): saved is NonNullable<typeof saved> => Boolean(saved));
  return existing.some((saved) => saved.prepId === prepId);
}

function matchesSource(
  parent: HistoryRecipe,
  line: HistoryComponent,
  child: HistoryRecipe,
  rule: Rule,
) {
  return (
    parent.sourceId === rule.parentId &&
    parent.kind === rule.parentKind &&
    parent.components.length === rule.parentComponentCount &&
    parent.components.filter((component) => component.id === line.id).length ===
      1 &&
    !line.ingredientId &&
    line.childId === child.id &&
    child.sourceId === rule.prepId &&
    child.kind === "prep" &&
    line.unit === rule.sourceRecipeUnit &&
    (line.sourceUnit ?? line.unit) === rule.sourceRecipeUnit &&
    Number(line.quantity) === Number(rule.sourceRecipeQuantity) &&
    Number(line.sourceQuantity ?? line.quantity) ===
      Number(rule.sourceRecipeQuantity) &&
    child.components.length === rule.expectedPrepInputs.length &&
    rule.expectedPrepInputs.every(
      (input) =>
        child.components.filter(
          (component) =>
            !component.childId &&
            Boolean(component.ingredientId) &&
            component.ingredientSourceId === input.ingredientSourceId &&
            component.unit === input.unit &&
            (component.sourceUnit ?? component.unit) === input.unit &&
            Number(component.quantity) === Number(input.quantity) &&
            Number(component.sourceQuantity ?? component.quantity) ===
              Number(input.quantity),
        ).length === 1,
    )
  );
}

/** Source composition, not a universal bottle-to-serving conversion. */
export function attachSourceWholePrepAllocations(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const parent of recipes) {
    const rule = allocations.rules.find(
      (candidate) => candidate.parentId === parent.sourceId,
    );
    if (!rule) continue;
    for (const line of parent.components) {
      const child = line.childId && graph.get(line.childId);
      if (!child || !matchesSource(parent, line, child, rule)) continue;
      const evidence = line.evidence;
      if (
        evidence?.sourceWholePrepAllocation ||
        evidence?.allocationFraction !== undefined ||
        evidence?.opsConfirmedAllocation ||
        evidence?.acceptedAllocation ||
        evidence?.estimatedServingAllocation ||
        evidence?.acceptedQuantity ||
        evidence?.assumptionBased ||
        evidence?.assumptionLabel ||
        hasParentAllocation(parent, child.sourceId)
      )
        continue;
      line.evidence = {
        ...evidence,
        allocationFraction: String(
          Number(rule.allocationNumerator) / Number(rule.allocationDenominator),
        ),
        sourceWholePrepAllocation: {
          ruleId: rule.id,
          version: allocations.version,
          ...allocations.provenance,
          sourceRecipeQuantity: rule.sourceRecipeQuantity,
          sourceRecipeUnit: rule.sourceRecipeUnit,
          allocationNumerator: rule.allocationNumerator,
          allocationDenominator: rule.allocationDenominator,
          displayQuantity: rule.displayQuantity,
          displayUnit: rule.displayUnit,
          interpretation: rule.interpretation,
          sourceRefs: rule.sourceRefs,
        },
      };
    }
  }
  return recipes;
}

/** Recheck the recorded source definition; stale evidence must not price a changed row. */
export function sourceWholePrepFraction(
  parent: HistoryRecipe,
  line: HistoryComponent,
  child: HistoryRecipe,
): number | null {
  const evidence = line.evidence?.sourceWholePrepAllocation;
  const rule = allocations.rules.find(
    (candidate) => candidate.id === evidence?.ruleId,
  );
  if (
    !rule ||
    !evidence ||
    evidence.version !== allocations.version ||
    evidence.operationsApproval !== allocations.provenance.operationsApproval ||
    evidence.sourceRecipeQuantity !== rule.sourceRecipeQuantity ||
    evidence.sourceRecipeUnit !== rule.sourceRecipeUnit ||
    evidence.allocationNumerator !== rule.allocationNumerator ||
    evidence.allocationDenominator !== rule.allocationDenominator ||
    evidence.displayQuantity !== rule.displayQuantity ||
    evidence.displayUnit !== rule.displayUnit ||
    line.evidence?.allocationFraction !== "1" ||
    line.evidence?.opsConfirmedAllocation ||
    line.evidence?.acceptedAllocation ||
    line.evidence?.estimatedServingAllocation ||
    line.evidence?.acceptedQuantity ||
    line.evidence?.assumptionBased ||
    line.evidence?.assumptionLabel ||
    hasParentAllocation(parent, child.sourceId) ||
    !matchesSource(parent, line, child, rule)
  )
    return null;
  return Number(rule.allocationNumerator) / Number(rule.allocationDenominator);
}
