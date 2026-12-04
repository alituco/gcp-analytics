import confirmations from "./opsRecipeConfirmations.v1.json";
import type {
  HistoryComponent,
  HistoryRecipe,
} from "../../costing/recipeCostHistory";

const sharedUnit = confirmations.iceburgerWorkbookUnit;
const lowCal = confirmations.portionRules.find(
  (rule) => rule.id === sharedUnit.sourceRuleId,
)!;

/** The unit belongs to this specific three-head prep and its unedited workbook lines. */
function confirmIceburgerPortion(
  parent: HistoryRecipe,
  line: HistoryComponent,
  prep: HistoryRecipe,
) {
  const quantity = Number(line.sourceQuantity ?? line.quantity);
  const [input] = prep.components;
  const [expected] = lowCal.expectedPrepInputs;
  if (
    parent.kind !== "menu" ||
    line.sharedSourceIneligible ||
    line.portionConfirmed ||
    line.purchasePortion ||
    line.sharedConversion ||
    line.prepBatchMeasurement ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    Number(line.quantity) !== quantity ||
    (line.sourceUnit ?? line.unit) !== lowCal.sourceRecipeUnit ||
    line.unit !== lowCal.sourceRecipeUnit ||
    prep.components.length !== 1 ||
    !input?.ingredientId ||
    input.childId ||
    input.purchasePortion ||
    input.sharedSourceIneligible ||
    input.ingredientSourceId !== expected.ingredientSourceId ||
    input.unit !== expected.unit ||
    (input.sourceUnit ?? input.unit) !== expected.unit ||
    Number(input.quantity) !== Number(expected.quantity) ||
    Number(input.sourceQuantity ?? input.quantity) !== Number(expected.quantity)
  )
    return;

  const evidence = { ...line.evidence };
  const estimate = evidence.estimatedServingAllocation;
  const existing = evidence.opsConfirmedAllocation?.ruleId;
  if (
    evidence.acceptedAllocation ||
    evidence.sourceWholePrepAllocation ||
    (evidence.opsConfirmedAllocation &&
      existing !== sharedUnit.id &&
      existing !== lowCal.id) ||
    (estimate && estimate.ruleId !== sharedUnit.previousEstimateId) ||
    (evidence.allocationFraction != null && !existing && !estimate)
  )
    return;
  if (estimate) {
    delete evidence.estimatedServingAllocation;
    if (evidence.assumptionLabel === estimate.assumption)
      delete evidence.assumptionLabel;
  }
  const numerator = quantity * Number(lowCal.allocationNumerator);
  const denominator = Number(lowCal.allocationDenominator);
  const original =
    parent.sourceId === lowCal.parentId &&
    quantity === Number(lowCal.sourceRecipeQuantity);
  line.evidence = {
    ...evidence,
    allocationFraction: String(numerator / denominator),
    opsConfirmedAllocation: {
      ...confirmations.provenance,
      version: confirmations.version,
      ruleId: original ? lowCal.id : sharedUnit.id,
      sourceRuleId: lowCal.id,
      ...(original
        ? {}
        : {
            receivedAt: sharedUnit.receivedAt,
            source: "User-confirmed reuse of the Ops portion for The Low Cal",
          }),
      workbookHeadPortion: true,
      sourceRecipeQuantity: String(quantity),
      sourceRecipeUnit: lowCal.sourceRecipeUnit,
      allocationNumerator: String(numerator),
      allocationDenominator: String(denominator),
      displayQuantity:
        quantity === 1 ? lowCal.displayQuantity : String(quantity) + "/3",
      displayUnit: lowCal.displayUnit,
      confirmation: original ? lowCal.confirmation : sharedUnit.confirmation,
    },
  };
}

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
      if (child.sourceId === sharedUnit.prepId) {
        confirmIceburgerPortion(recipe, line, child);
        continue;
      }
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
