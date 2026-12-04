import type { HistoryRecipe } from "../../costing/recipeCostHistory";
import accepted from "./acceptedRecipeAssumptions.v1.json";
import toppings from "./toppingPortionEstimates.v1.json";

const mustard = accepted.portionRules.find((rule) => rule.prepId === "2048")!;
const ranch = accepted.portionRules.find((rule) => rule.prepId === "2045")!;
const spicyRules = toppings.rules.filter((rule) => rule.prepId === "2044");
const spicyParentIds = new Set(spicyRules.flatMap((rule) => rule.parentIds));
const friesRule = "well-d-onion-1165-spicy-ranch-one-sixteenth-bottle-v1";

function matchesIngredientInputs(
  prep: HistoryRecipe | undefined,
  inputs: typeof mustard.expectedPrepInputs,
) {
  return (
    prep?.kind === "prep" &&
    prep.components.length === inputs.length &&
    inputs.every((expected) =>
      prep.components.some(
        (line) =>
          !line.childId &&
          line.ingredientId &&
          !line.purchasePortion &&
          line.ingredientSourceId === expected.ingredientSourceId &&
          line.unit === expected.unit &&
          Number(line.quantity) === Number(expected.quantity),
      ),
    )
  );
}

function mustardYield(prep: HistoryRecipe) {
  if (!matchesIngredientInputs(prep, mustard.expectedPrepInputs)) return null;
  const mayonnaiseOz =
    (Number(mustard.mayonnaiseVolumeFlOz) *
      Number(mustard.tablespoonsPerFlOz) *
      Number(mustard.mayonnaiseGramsPerTablespoon)) /
    Number(mustard.gramsPerWeightOz);
  const oz =
    mayonnaiseOz +
    Number(mustard.mustardWeightOz) +
    Number(mustard.seasoningWeightOz);
  return {
    oz,
    assumption:
      "Estimated Creamy Mustard batch weight from the workbook ingredients and the reviewed mayonnaise weight conversion.",
  };
}

function spicyYield(prep: HistoryRecipe, graph: Map<string, HistoryRecipe>) {
  if (prep.components.length !== 2) return null;
  const cholula = prep.components.find(
    (line) =>
      line.ingredientSourceId === "1099" && line.ingredientId && !line.childId,
  );
  const nested = prep.components.find(
    (line) =>
      line.childId &&
      !line.ingredientId &&
      graph.get(line.childId)?.kind === "prep" &&
      graph.get(line.childId)?.sourceId === ranch.prepId,
  );
  if (
    !cholula ||
    cholula.purchasePortion ||
    cholula.unit !== "fl oz" ||
    Number(cholula.quantity) !== 8 ||
    !nested ||
    nested.purchasePortion
  )
    return null;

  let ranchFlOz: number;
  if (nested.unit === "fl oz" && nested.portionConfirmed) {
    ranchFlOz = Number(nested.quantity);
  } else {
    const basis = nested.evidence?.acceptedAllocation;
    if (
      basis?.id !== ranch.id ||
      !matchesIngredientInputs(
        graph.get(nested.childId!),
        ranch.expectedPrepInputs,
      ) ||
      nested.unit !== ranch.sourceRecipeUnit ||
      Number(nested.quantity) !== 8 ||
      nested.evidence?.allocationFraction != null ||
      nested.evidence?.opsConfirmedAllocation
    )
      return null;
    ranchFlOz = Number(nested.quantity) * Number(basis.flOzPerRecipeUnit);
  }
  if (!Number.isFinite(ranchFlOz) || ranchFlOz <= 0) return null;
  return {
    flOz: 8 + ranchFlOz,
    summedInputVolumes: true,
    assumption: `Estimated Spicy Ranch yield from 8 fl oz Cholula and ${ranchFlOz} fl oz Ranch.`,
  };
}

/** Recompute only the documented sauce yields after effective portions and unit conversions are applied. */
export function applyNominalSauceYields(
  brand: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brand !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const spicy = new Map<string, number | null>();
  const withYields = recipes.map((prep) => {
    if (prep.kind !== "prep") return prep;
    const explicit = prep.batchYieldFlOz != null || prep.batchYieldOz != null;
    if (prep.sourceId === mustard.prepId) {
      return {
        ...prep,
        workbookWeightYield: explicit ? null : mustardYield(prep),
      };
    }
    if (prep.sourceId !== "2044") return prep;
    const nominal = explicit ? null : spicyYield(prep, graph);
    spicy.set(prep.id, prep.batchYieldFlOz ?? nominal?.flOz ?? null);
    return { ...prep, workbookVolumeYield: nominal };
  });
  if (!spicy.size) return withYields;
  return withYields.map((parent) => {
    if (parent.kind !== "menu" || !spicyParentIds.has(parent.sourceId))
      return parent;
    const components = parent.components.map((line) => {
      if (!line.childId || !spicy.has(line.childId) || line.portionConfirmed)
        return line;
      const previous = line.evidence?.estimatedServingAllocation;
      const rule = spicyRules.find(
        (rule) =>
          rule.id === previous?.ruleId &&
          rule.parentIds.includes(parent.sourceId),
      );
      if (!rule || !previous) return line;
      const output = spicy.get(line.childId);
      if (output === 16 && Number(previous.allocationDenominator) === 16)
        return line;
      // A measured weight or unknown Ranch amount no longer supports the old 16-fl-oz allocation.
      const evidence = { ...line.evidence };
      delete evidence.allocationFraction;
      delete evidence.assumptionLabel;
      delete evidence.estimatedServingAllocation;
      if (!output) return { ...line, evidence };
      const isBottleFraction = rule.id === friesRule;
      const fraction = isBottleFraction
        ? Number(rule.sourceRecipeQuantity)
        : Number(rule.displayQuantity) / output;
      const volume = isBottleFraction
        ? output * fraction
        : Number(rule.displayQuantity);
      const assumption = isBottleFraction
        ? `Estimated Spicy Ranch portion: ${rule.sourceRecipeQuantity} of the ${output} fl oz bottle (${volume} fl oz).`
        : `Estimated Spicy Ranch portion: ${volume} fl oz from a ${output} fl oz bottle.`;
      return {
        ...line,
        evidence: {
          ...evidence,
          allocationFraction: String(fraction),
          assumptionLabel: assumption,
          estimatedServingAllocation: {
            ...previous,
            allocationNumerator: String(volume),
            allocationDenominator: String(output),
            displayQuantity: String(volume),
            assumption,
          },
        },
      };
    });
    return { ...parent, components };
  });
}
