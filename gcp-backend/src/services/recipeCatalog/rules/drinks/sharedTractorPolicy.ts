import estimate from "./tractorServingEstimate.v1.json";
import type {
  HistoryComponent,
  HistoryRecipe,
} from "../../costing/recipeCostHistory";

type Batch = {
  prepId: string;
  confirmation?: string;
  batchSource?: string;
  expectedPrepInputs: {
    ingredientSourceId: string;
    quantity: string;
    unit: string;
    effectiveUnit?: string;
  }[];
};
const batches: Batch[] = estimate.batches;
const carton = Number(estimate.concentrateBatchFlOz),
  prepared = Number(estimate.preparedBatchFlOz);
const provenance = {
  ...estimate.sharedPolicyProvenance,
  version: estimate.version,
};
const quantity = (line: HistoryComponent) =>
  line.sourceQuantity ?? line.quantity;
const unit = (line: HistoryComponent) => line.sourceUnit ?? line.unit;
const format = (n: number) => String(Number(n.toPrecision(12)));
function equal(a: unknown, b: unknown) {
  return (
    a !== null &&
    a !== undefined &&
    a !== "" &&
    b !== null &&
    b !== undefined &&
    b !== "" &&
    Number.isFinite(Number(a)) &&
    Number(a) === Number(b)
  );
}
function own(line: HistoryComponent, ruleId: string) {
  return (
    line.evidence?.estimatedServingAllocation?.ruleId === ruleId &&
    line.evidence?.estimatedServingAllocation?.version === estimate.version
  );
}
function supersededOwn(line: HistoryComponent, ruleId: string) {
  const saved = line.evidence?.estimatedServingAllocation;
  const prior = estimate.revision.supersededPolicies.find(
    (policy) => policy.version === saved?.version,
  );
  const replacements = prior?.ruleIds as Record<string, string> | undefined;
  return Boolean(
    saved &&
    replacements?.[String(saved.ruleId)] === ruleId &&
    equal(saved.sourceRecipeQuantity, quantity(line)) &&
    saved.sourceRecipeUnit === unit(line),
  );
}
function replayableOwn(line: HistoryComponent, ruleId: string) {
  return own(line, ruleId) || supersededOwn(line, ruleId);
}
function originalOrOwnedQuantity(
  line: HistoryComponent,
  ruleId: string,
  original: string,
  effective: string,
) {
  if (equal(line.quantity, original)) return true;
  if (own(line, ruleId) && equal(line.quantity, effective)) return true;
  // Only a tagged prior policy can be repriced from its saved effective amount.
  return (
    supersededOwn(line, ruleId) &&
    equal(
      line.quantity,
      line.evidence?.estimatedServingAllocation?.concentrateFlOz ??
        line.evidence?.estimatedServingAllocation?.displayQuantity,
    )
  );
}
/** A separate explicit/accepted allocation always wins over this estimated fallback. */
export function allocationAvailable(line: HistoryComponent, ruleId: string) {
  if (line.evidence?.acceptedAllocation != null) return false;
  const confirmed = line.evidence?.opsConfirmedAllocation;
  if (
    confirmed != null &&
    !(
      (own(line, ruleId) &&
        confirmed.ruleId === ruleId &&
        confirmed.version === estimate.version) ||
      (supersededOwn(line, ruleId) &&
        confirmed.ruleId ===
          line.evidence?.estimatedServingAllocation?.ruleId &&
        confirmed.version ===
          line.evidence?.estimatedServingAllocation?.version)
    )
  )
    return false;
  return (
    replayableOwn(line, ruleId) ||
    !["allocationFraction", "estimatedServingAllocation"].some(
      (key) =>
        line.evidence?.[key] !== undefined && line.evidence?.[key] !== null,
    )
  );
}

function matchingBatch(graph: Map<string, HistoryRecipe>, prepId: string) {
  const batch = batches.find((candidate) => candidate.prepId === prepId);
  const matches = [...graph.values()].filter(
    (recipe) => recipe.sourceId === prepId,
  );
  if (!batch || matches.length !== 1) return null;
  const recipe = matches[0];
  if (
    recipe.kind !== "prep" ||
    recipe.components.length !== batch.expectedPrepInputs.length ||
    !batch.expectedPrepInputs.every(
      (input) =>
        recipe.components.filter(
          (line) =>
            !line.childId &&
            line.ingredientId &&
            line.ingredientSourceId === input.ingredientSourceId &&
            unit(line) === input.unit &&
            equal(quantity(line), input.quantity) &&
            equal(line.quantity, input.quantity) &&
            line.unit === (input.effectiveUnit ?? input.unit),
        ).length === 1,
    )
  )
    return null;
  return { batch, recipe };
}
function preserveSource(line: HistoryComponent) {
  line.sourceQuantity ??= line.quantity;
  line.sourceUnit ??= line.unit;
}
function allocation(
  line: HistoryComponent,
  ruleId: string,
  fraction: number,
  displayQuantity: string,
  displayUnit: string,
  assumption: string,
  metadata: Record<string, unknown> = {},
  batch?: Batch,
) {
  line.calculatedForCosting = true;
  line.evidence = {
    ...line.evidence,
    allocationFraction: String(fraction),
    assumptionBased: true,
    assumptionLabel: assumption,
    ...(batch?.confirmation
      ? {
          opsConfirmedAllocation: {
            ruleId,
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
      ...provenance,
      ruleId,
      sourceRecipeQuantity: quantity(line),
      sourceRecipeUnit: unit(line),
      displayQuantity,
      displayUnit,
      assumption,
      ...metadata,
    },
  };
}
function fountainDefinition(graph: Map<string, HistoryRecipe>, prepId: string) {
  const definition = estimate.fountainDefinitions.find(
    (candidate) => candidate.prepId === prepId,
  );
  const matches = [...graph.values()].filter(
    (recipe) => recipe.sourceId === prepId,
  );
  if (
    !definition ||
    matches.length !== 1 ||
    !batches.every((batch) => matchingBatch(graph, batch.prepId))
  )
    return null;
  const recipe = matches[0],
    ruleId =
      "ruleId" in definition && typeof definition.ruleId === "string"
        ? definition.ruleId
        : `composite-fountain-${prepId}-shared-serving-v1`;
  if (
    recipe.kind !== "prep" ||
    recipe.components.length !== definition.expectedInputs.length
  )
    return null;
  const inputs = definition.expectedInputs.map((input) => {
    const lines = recipe.components.filter(
      (line) =>
        unit(line) === input.unit &&
        equal(quantity(line), input.quantity) &&
        (input.targetKind === "ingredient"
          ? !line.childId &&
            line.ingredientId &&
            line.ingredientSourceId === input.sourceId
          : !line.ingredientId &&
            line.childId &&
            graph.get(line.childId)?.sourceId === input.sourceId),
    );
    if (lines.length !== 1) return null;
    const line = lines[0];
    const effective = format(
      Number(input.quantity) * Number(definition.allowanceFactor),
    );
    if (
      !allocationAvailable(line, ruleId) ||
      line.unit !== input.unit ||
      !(input.targetKind === "ingredient"
        ? originalOrOwnedQuantity(line, ruleId, input.quantity, effective)
        : equal(line.quantity, input.quantity))
    )
      return null;
    return { input, line };
  });
  return inputs.some((input) => !input)
    ? null
    : { definition, recipe, ruleId, inputs: inputs.map((input) => input!) };
}
/** These edges load definition evidence only; they never add an ingredient or charge another batch. */
export function tractorPolicyDependencySourcePairs(brandKey: string) {
  return brandKey === "mooyah"
    ? estimate.namedFlavorMenus.map((rule) => ({
        parentSourceId: rule.recipeId,
        parentKind: "menu" as const,
        childSourceId: rule.prepId,
        childKind: "prep" as const,
      }))
    : [];
}

/** Full definition guard shared with runtime drink-content links. */
export function hasMatchingFountainDefinition(
  graph: Map<string, HistoryRecipe>,
  sourceId: string,
): boolean {
  return fountainDefinition(graph, sourceId) !== null;
}

/** Replay the same reviewed carton yield and regular-drink allowance across compatible drink definitions. */
export function attachSharedTractorPolicy(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const batch of batches) {
    const match = matchingBatch(graph, batch.prepId);
    if (match)
      match.recipe.evidence = {
        ...match.recipe.evidence,
        preparedBatchYield: {
          ...provenance,
          quantity: estimate.preparedBatchFlOz,
          unit: "fl oz",
          concentrateFlOz: estimate.concentrateBatchFlOz,
          ...(batch.confirmation
            ? {
                confirmation: batch.confirmation,
                operationsApproval: "Confirmed for the specific yield only",
              }
            : {
                assumption: batch.batchSource,
                operationsApproval: "Estimate; Operations review pending",
              }),
        },
      };
  }
  for (const rule of estimate.namedFlavorMenus) {
    const parents = recipes.filter(
      (recipe) => recipe.sourceId === rule.recipeId && recipe.kind === "menu",
    );
    const batch = matchingBatch(graph, rule.prepId);
    if (parents.length !== 1 || !batch || parents[0].components.length !== 1)
      continue;
    const parent = parents[0],
      line = parent.components[0],
      ruleId = rule.ruleId;
    const concentrate = format(
      (Number(estimate.rule.servingFlOz) * carton) / prepared,
    );
    if (
      !line.ingredientId ||
      line.childId ||
      line.ingredientSourceId !== rule.ingredientSourceId ||
      unit(line) !== rule.sourceUnit ||
      !equal(quantity(line), rule.sourceQuantity) ||
      line.unit !== rule.effectiveUnit ||
      !allocationAvailable(line, ruleId) ||
      !originalOrOwnedQuantity(line, ruleId, rule.sourceQuantity, concentrate)
    )
      continue;
    const assumption =
      "Assumption — Ops pending: restore 24 fl oz prepared beverage per regular Tractor drink, including the accepted refill allowance. All reviewed Tractor flavors use 304 prepared fl oz per 32 concentrate fl oz; the original exported pour remains recorded.";
    preserveSource(line);
    line.quantity = concentrate;
    line.calculatedForCosting = true;
    line.evidence = {
      ...line.evidence,
      assumptionBased: true,
      assumptionLabel: assumption,
      estimatedServingAllocation: {
        ...provenance,
        ruleId,
        sourceRecipeQuantity: rule.sourceQuantity,
        sourceRecipeUnit: rule.sourceUnit,
        displayQuantity: estimate.rule.servingFlOz,
        displayUnit: "fl oz prepared",
        concentrateFlOz: concentrate,
        preparedBatchFlOz: estimate.preparedBatchFlOz,
        concentrateBatchFlOz: estimate.concentrateBatchFlOz,
        assumption,
      },
    };
    parent.evidence = {
      ...parent.evidence,
      servingEstimate: {
        quantity: estimate.rule.servingFlOz,
        unit: "fl oz",
        includesRefills: estimate.rule.includesRefills,
        label: estimate.rule.label,
        note: "24 fl oz total including a refill allowance; restored by user on 2026-10-26. Shared Tractor dilution applied once.",
      },
    };
  }
  for (const definition of estimate.fountainDefinitions) {
    const match = fountainDefinition(graph, definition.prepId);
    if (!match) continue;
    const factor = Number(definition.allowanceFactor);
    const assumption = `Assumption — Ops pending: ${definition.servingFlOz} fl oz whole fountain drink using the exported flavor mix. Small Tractor BATCH quantities are interpreted as weighted concentrate fl oz and divided by the shared 32-fl-oz concentrate carton. ${factor === 1 ? "Source kids/large quantities are retained without a refill multiplier." : "The regular source 20-fl-oz drink is scaled once by 1.2 to the restored 24-fl-oz allowance, including refills."} Each flavor remains one part of the drink.`;
    match.recipe.evidence = {
      ...match.recipe.evidence,
      servingEstimate: {
        quantity: definition.servingFlOz,
        unit: "fl oz",
        includesRefills: factor !== 1,
        label: "Portion estimate",
        note: assumption,
      },
    };
    for (const { input, line } of match.inputs) {
      const concentrate = Number(input.quantity) * factor;
      if (input.targetKind === "recipe") {
        const batch = matchingBatch(graph, input.sourceId)!.batch;
        allocation(
          line,
          match.ruleId,
          concentrate / carton,
          format((concentrate * prepared) / carton),
          "fl oz prepared",
          assumption,
          {
            weightedConcentrateFlOz: format(concentrate),
            totalServingFlOz: definition.servingFlOz,
            batchFlOz: estimate.preparedBatchFlOz,
            concentrateBatchFlOz: estimate.concentrateBatchFlOz,
            allowanceFactor: definition.allowanceFactor,
            batchSource: batch.batchSource ?? "Ops confirmed",
          },
          batch,
        );
      } else {
        preserveSource(line);
        line.quantity = format(concentrate);
        line.calculatedForCosting = true;
        line.evidence = {
          ...line.evidence,
          assumptionBased: true,
          assumptionLabel: assumption,
          estimatedServingAllocation: {
            ...provenance,
            ruleId: match.ruleId,
            sourceRecipeQuantity: input.quantity,
            sourceRecipeUnit: input.unit,
            displayQuantity: format(concentrate),
            displayUnit: "fl oz syrup",
            allowanceFactor: definition.allowanceFactor,
            assumption,
          },
        };
      }
    }
  }
  // One named source fountain serving takes the child's whole serving, without scaling it again.
  for (const parent of recipes)
    for (const line of parent.components) {
      if (!line.childId || line.ingredientId) continue;
      const child = graph.get(line.childId);
      if (!child) continue;
      const definition = estimate.fountainDefinitions.find(
        (candidate) => candidate.prepId === child.sourceId,
      );
      const ruleId =
        definition &&
        "parentRuleId" in definition &&
        typeof definition.parentRuleId === "string"
          ? definition.parentRuleId
          : `fountain-parent-${child.sourceId}-one-serving-v1`;
      if (
        !definition ||
        !hasMatchingFountainDefinition(graph, child.sourceId) ||
        unit(line) !== definition.parentUnit ||
        line.unit !== definition.parentUnit ||
        !equal(quantity(line), "1") ||
        !equal(line.quantity, "1") ||
        !allocationAvailable(line, ruleId)
      )
        continue;
      const assumption = `Assumption — Ops pending: one ${definition.parentUnit} source unit uses one reviewed ${definition.servingFlOz}-fl-oz fountain serving. The child's serving allowance is applied once; source quantity and unit are preserved.`;
      allocation(
        line,
        ruleId,
        1,
        definition.servingFlOz,
        "fl oz prepared",
        assumption,
        {
          totalServingFlOz: definition.servingFlOz,
          allowanceFactor: "1",
        },
      );
    }
  return recipes;
}
