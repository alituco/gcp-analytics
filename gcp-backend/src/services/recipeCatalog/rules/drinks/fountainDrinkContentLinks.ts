import { createHash } from "node:crypto";
import links from "./fountainDrinkContentLinks.v1.json";
import type {
  HistoryComponent,
  HistoryRecipe,
} from "../../costing/recipeCostHistory";
import { hasMatchingFountainDefinition } from "./tractorServingEstimate";

/** These are dependency hints only. Full source definitions are validated before adding a cost line. */
export function fountainDrinkDependencySourcePairs(brandKey: string) {
  return brandKey === "mooyah"
    ? links.rules.map(
        (rule) => [rule.parentSourceId, rule.childSourceId] as const,
      )
    : [];
}

export function fountainDrinkContentComponentId(
  parentId: string,
  ruleId: string,
) {
  const hash = createHash("sha256")
    .update(`recipe-catalog:runtime-fountain-content:${parentId}:${ruleId}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function isExpectedCup(line: HistoryComponent, ingredientSourceId: string) {
  return (
    Boolean(line.ingredientId) &&
    !line.childId &&
    line.ingredientSourceId === ingredientSourceId &&
    (line.sourceUnit ?? line.unit) === "ea" &&
    Number(line.sourceQuantity ?? line.quantity) === 1 &&
    line.unit === "ea" &&
    Number(line.quantity) === 1
  );
}

/** Add reviewed drink contents only to the unchanged cup-only source recipe. */
export function attachFountainDrinkContentLinks(
  brandKey: string,
  recipes: HistoryRecipe[],
): HistoryRecipe[] {
  if (brandKey !== "mooyah") return recipes;
  const graph = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  for (const rule of links.rules) {
    const parents = recipes.filter(
      (recipe) =>
        recipe.sourceId === rule.parentSourceId && recipe.kind === "menu",
    );
    const children = recipes.filter(
      (recipe) =>
        recipe.sourceId === rule.childSourceId && recipe.kind === "prep",
    );
    if (parents.length !== 1 || children.length !== 1) continue;
    const parent = parents[0],
      child = children[0];
    if (!hasMatchingFountainDefinition(graph, child.sourceId)) continue;
    const componentId = fountainDrinkContentComponentId(parent.id, rule.id);
    // Replaying this helper is idempotent. A stored or differently inferred link
    // is never duplicated or silently replaced.
    const existing = parent.components.find((line) => line.id === componentId);
    if (existing) continue;
    if (
      parent.components.length !== 1 ||
      !isExpectedCup(parent.components[0], rule.cupIngredientSourceId)
    )
      continue;
    parent.components.push({
      id: componentId,
      name: child.name,
      quantity: "1",
      unit: rule.sourceUnit,
      sourceQuantity: "1",
      sourceUnit: rule.sourceUnit,
      ingredientId: null,
      childId: child.id,
      evidence: {
        allocationFraction: "1",
        assumptionLabel: rule.assumption,
        runtimeDrinkContentLink: {
          ...rule,
          version: links.version,
          quantity: "1",
          unit: rule.sourceUnit,
          originalDefinitionUnchanged: true,
          allocationNote:
            "One prepared fountain serving; its allowance is applied inside the child recipe exactly once.",
        },
      },
    });
  }
  return recipes;
}

/** Minimal display metadata for the same validated components used by the calculator. */
export function runtimeFountainDrinkComponents(
  recipe: HistoryRecipe | undefined,
  recipes: HistoryRecipe[],
) {
  if (!recipe) return [];
  const graph = new Map(recipes.map((entry) => [entry.id, entry]));
  return recipe.components.flatMap((component, index) => {
    const rule = links.rules.find(
      (candidate) =>
        candidate.parentSourceId === recipe.sourceId &&
        candidate.id === component.evidence?.runtimeDrinkContentLink?.id,
    );
    const child = component.childId && graph.get(component.childId);
    if (
      !rule ||
      !child ||
      child.sourceId !== rule.childSourceId ||
      component.id !== fountainDrinkContentComponentId(recipe.id, rule.id)
    )
      return [];
    return [
      {
        componentId: component.id,
        position: index + 1,
        quantity: component.quantity,
        unit: component.unit,
        assumption: rule.assumption,
        recipe: {
          recipeId: child.id,
          sourceId: child.sourceId,
          name: child.name,
          recipeType: child.kind,
        },
      },
    ];
  });
}
