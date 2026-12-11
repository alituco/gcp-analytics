import type {
  EditorOptions,
  FixedPortionUnit,
  ProductMeasurementOption,
  RecipeChange,
  RecipeDefinition,
  RecipeLine,
} from "./recipeEditorApi";
import { comparableUnit } from "./purchaseHistoryMetrics";

export const batchYieldHistoryNote =
  "This yield applies to every date that uses the same batch recipe.";

export type DraftLine = RecipeLine & { key: number; original?: RecipeLine };

function sameEditorLine(a: RecipeLine, b: RecipeLine) {
  return (
    a.sourceComponentId === b.sourceComponentId &&
    a.ingredientId === b.ingredientId &&
    a.subRecipeId === b.subRecipeId &&
    a.quantity === b.quantity &&
    a.unit === b.unit &&
    a.portionConfirmationRevision === b.portionConfirmationRevision &&
    a.purchasePortion?.ingredientId === b.purchasePortion?.ingredientId &&
    a.purchasePortion?.quantity === b.purchasePortion?.quantity &&
    a.purchasePortion?.unit === b.purchasePortion?.unit
  );
}

export function isBatchYieldOnlyChange(
  before: RecipeDefinition | null | undefined,
  after: RecipeDefinition,
) {
  return (
    before?.kind === "prep" &&
    after.kind === "prep" &&
    (before.batchYieldOz !== after.batchYieldOz ||
      (before.batchYieldFlOz ?? null) !== (after.batchYieldFlOz ?? null)) &&
    (before.alternativeIngredientId ?? null) ===
      (after.alternativeIngredientId ?? null) &&
    before.name === after.name &&
    before.lines.length === after.lines.length &&
    before.lines.every((line, index) =>
      sameEditorLine(line, after.lines[index]),
    )
  );
}

// Preserve independent draft edits when a measurement updates the published recipe.
export function mergeReviewedLines(
  before: RecipeDefinition,
  after: RecipeDefinition,
  draft: DraftLine[],
): DraftLine[] | null {
  if (
    before.name !== after.name ||
    before.kind !== after.kind ||
    (before.alternativeIngredientId ?? null) !==
      (after.alternativeIngredientId ?? null) ||
    before.batchYieldOz !== after.batchYieldOz ||
    (before.batchYieldFlOz ?? null) !== (after.batchYieldFlOz ?? null) ||
    before.lines.length !== after.lines.length
  )
    return null;
  const result = [...draft];
  for (const [index, oldLine] of before.lines.entries()) {
    const newLine = after.lines[index];
    if (
      oldLine.sourceComponentId !== newLine.sourceComponentId ||
      oldLine.ingredientId !== newLine.ingredientId ||
      oldLine.subRecipeId !== newLine.subRecipeId
    )
      return null;
    const target = result.findIndex(
      (line) =>
        line.original === oldLine ||
        (oldLine.sourceComponentId !== null &&
          line.original?.sourceComponentId === oldLine.sourceComponentId),
    );
    if (sameEditorLine(oldLine, newLine)) {
      if (target >= 0)
        result[target] = { ...result[target], original: newLine };
      continue;
    }
    if (target < 0 || !sameEditorLine(result[target], oldLine)) return null;
    result[target] = { ...newLine, key: result[target].key, original: newLine };
  }
  return result;
}

export function purchasePortion(
  unit: ProductMeasurementOption["purchaseUnit"],
) {
  return unit === "fl_oz" ? "1 US fl oz" : "1 item (each)";
}

export function measuredWeight(input: string) {
  const weight = Number(input);
  return Number.isFinite(weight) && weight > 0 ? weight : null;
}

const centralDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function businessDate(date = new Date()): string {
  return centralDate.format(date);
}

export function dateLabel(value: string): string {
  return new Date(value.slice(0, 10) + "T12:00:00").toLocaleDateString(
    "en-US",
    { month: "short", day: "numeric", year: "numeric" },
  );
}

export const batchYieldUnits = ["oz", "lb", "fl oz"] as const;
export type BatchYieldInputUnit = (typeof batchYieldUnits)[number];

export function batchYieldValues(
  quantity: number | null,
  unit: BatchYieldInputUnit,
) {
  return {
    batchYieldOz:
      quantity == null || unit === "fl oz"
        ? null
        : quantity * (unit === "lb" ? 16 : 1),
    batchYieldFlOz: unit === "fl oz" ? quantity : null,
  };
}

export function batchYieldField(
  prep: EditorOptions["preps"][number] | undefined,
  selectedUnit: BatchYieldInputUnit | null,
  definition: Pick<RecipeDefinition, "batchYieldOz" | "batchYieldFlOz">,
) {
  const savedUnit =
    definition.batchYieldFlOz != null
      ? "fl oz"
      : definition.batchYieldOz != null
        ? "oz"
        : null;
  const unit =
    selectedUnit ?? savedUnit ?? prep?.yieldUnit ?? prep?.portionUnit ?? "oz";
  const quantity =
    unit === "fl oz"
      ? definition.batchYieldFlOz
      : definition.batchYieldOz == null
        ? null
        : definition.batchYieldOz / (unit === "lb" ? 16 : 1);
  return { unit, quantity };
}

export function formatQuantity(line: RecipeLine) {
  return line.quantity === null
    ? "quantity pending"
    : [line.quantity, isEachUnit(line.unit) ? "each" : line.unit]
        .filter((value) => value != null && value !== "")
        .join(" ");
}

export function lineName(line: RecipeLine, names: ReadonlyMap<string, string>) {
  return (
    names.get(line.ingredientId ?? line.subRecipeId ?? "") ??
    line.targetName ??
    (line.ingredientId ? "Ingredient" : "Recipe")
  );
}

export function describeChange(
  change: RecipeChange,
  names: ReadonlyMap<string, string>,
): string[] {
  const before = change.previousDefinition,
    after = change.definition;
  if (!before) return ["Created recipe"];
  const changes: string[] = [];
  if (
    (before.alternativeIngredientId ?? null) !==
    (after.alternativeIngredientId ?? null)
  )
    changes.push(
      after.alternativeIngredientId
        ? "Purchased alternative: " +
            (names.get(after.alternativeIngredientId) ??
              "Unavailable ingredient")
        : "Removed purchased alternative",
    );
  if (before.name !== after.name)
    changes.push(before.name + " → " + after.name);
  if ((before.batchYieldFlOz ?? null) !== (after.batchYieldFlOz ?? null))
    changes.push(
      "Finished batch volume: " +
        (before.batchYieldFlOz == null
          ? "unset"
          : before.batchYieldFlOz + " fl oz") +
        " → " +
        (after.batchYieldFlOz == null
          ? "unset"
          : after.batchYieldFlOz + " fl oz"),
    );
  if (before.batchYieldOz !== after.batchYieldOz)
    changes.push(
      "Finished batch weight: " +
        (before.batchYieldOz === null ? "unset" : before.batchYieldOz + " oz") +
        " → " +
        (after.batchYieldOz === null ? "unset" : after.batchYieldOz + " oz"),
    );
  const sameItem = (a: RecipeLine, b: RecipeLine) =>
    a.ingredientId === b.ingredientId && a.subRecipeId === b.subRecipeId;
  const samePurchase = (a: RecipeLine, b: RecipeLine) =>
    a.purchasePortion?.ingredientId === b.purchasePortion?.ingredientId &&
    a.purchasePortion?.quantity === b.purchasePortion?.quantity &&
    a.purchasePortion?.unit === b.purchasePortion?.unit;
  const remaining = [...before.lines];
  // First pair unchanged rows, including repeated occurrences of an ingredient.
  const changed = after.lines.filter((next) => {
    const index = remaining.findIndex(
      (prior) =>
        sameItem(prior, next) &&
        prior.quantity === next.quantity &&
        prior.unit === next.unit &&
        samePurchase(prior, next),
    );
    if (index < 0) return true;
    remaining.splice(index, 1);
    return false;
  });
  for (const next of changed) {
    const corresponding = remaining.findIndex((prior) => sameItem(prior, next));
    if (corresponding < 0) {
      changes.push(
        "Added " + lineName(next, names) + " (" + formatQuantity(next) + ")",
      );
    } else {
      const [prior] = remaining.splice(corresponding, 1);
      if (prior.quantity !== next.quantity || prior.unit !== next.unit)
        changes.push(
          lineName(next, names) +
            ": " +
            formatQuantity(prior) +
            " → " +
            formatQuantity(next),
        );
      if (!samePurchase(prior, next)) {
        const measurement = next.purchasePortion ?? prior.purchasePortion!;
        const ingredient =
          names.get(measurement.ingredientId) ?? lineName(next, names);
        changes.push(
          next.purchasePortion
            ? `Confirmed ${measurement.quantity} ${measurement.unit} of ${ingredient}`
            : `Cleared purchase measurement for ${ingredient}`,
        );
      }
    }
  }
  for (const prior of remaining)
    changes.push(
      "Removed " + lineName(prior, names) + " (" + formatQuantity(prior) + ")",
    );
  const previousConfirmations = new Set(
    before.lines.map((line) => line.portionConfirmationRevision),
  );
  for (const line of after.lines) {
    if (
      line.portionConfirmationRevision &&
      !previousConfirmations.has(line.portionConfirmationRevision)
    ) {
      changes.push(
        "Confirmed portion for " +
          lineName(line, names) +
          " (" +
          formatQuantity(line) +
          ")",
      );
    }
  }
  return changes.length ? changes : ["Saved recipe definition"];
}

function isEachUnit(unit: string | null) {
  return ["ea", "each", "ct", "count", "piece", "pieces"].includes(
    unit?.trim().toLowerCase() ?? "",
  );
}

function fluidOunceFactor(unit: string | null) {
  if (!unit) return null;
  const label = unit.replace(/\./g, "").trim();
  const physical = comparableUnit(
    /^(?:us\s+)?(?:fl\s*oz|fluid\s+ounces?)$/i.test(label) ? "fl oz" : label,
  );
  return physical?.[0] === "fl oz" ? physical[1] : null;
}

type Portion = Pick<RecipeLine, "quantity" | "unit">;

export function fluidOunces(portion?: Portion): number | null {
  if (portion?.quantity == null) return null;
  const factor = fluidOunceFactor(portion.unit);
  if (factor === null) return null;
  const volume = portion.quantity * factor;
  return Number.isFinite(volume) ? volume : null;
}

export function workbookVolumeSuggestion(
  line: RecipeLine,
  original?: RecipeLine,
  workbook?: Pick<RecipeLine, "sourceComponentId" | "quantity" | "unit">,
) {
  if (
    !original ||
    !workbook?.sourceComponentId ||
    workbook.sourceComponentId !== line.sourceComponentId ||
    !samePortion(line, original) ||
    fluidOunces(line) !== null
  )
    return null;
  const volume = fluidOunces(workbook);
  return volume !== null && volume > 0 ? volume : null;
}

export function editablePortionUnit(
  unit: string | null,
  fixedUnit?: FixedPortionUnit | null,
) {
  if (fixedUnit === "ea") return isEachUnit(unit) ? "ea" : null;
  if (fixedUnit === "fl oz") return fluidOunceFactor(unit) ? "fl oz" : null;
  const key = unit?.trim().toLowerCase();
  if (key && ["oz", "oz.", "ounce", "ounces"].includes(key)) return "oz";
  if (key && ["lb", "lb.", "lbs", "lbs.", "pound", "pounds"].includes(key))
    return "lb";
  return null;
}

export type ComponentChoice =
  | (EditorOptions["ingredients"][number] & { type: "ingredient" })
  | (EditorOptions["preps"][number] & { type: "prep" })
  | (EditorOptions["menuItems"][number] & { type: "menu" });

export function lineForChoice(option: ComponentChoice): RecipeLine {
  return {
    ingredientId: option.type === "ingredient" ? option.id : null,
    subRecipeId: option.type === "ingredient" ? null : option.id,
    quantity: option.portionUnit === "ea" ? 1 : null,
    unit: option.portionUnit ?? "oz",
    sourceComponentId: null,
    targetName: option.name,
  };
}

function samePortion(line: RecipeLine, original: RecipeLine) {
  return (
    line.sourceComponentId === original.sourceComponentId &&
    line.ingredientId === original.ingredientId &&
    line.subRecipeId === original.subRecipeId &&
    line.quantity === original.quantity &&
    line.unit === original.unit
  );
}

export function hasEnteredPortion(
  line: RecipeLine,
  fixedUnit?: FixedPortionUnit | null,
  original?: RecipeLine,
) {
  if (original && samePortion(line, original)) return true;
  return (
    line.quantity !== null &&
    Number.isFinite(line.quantity) &&
    line.quantity > 0 &&
    (fixedUnit
      ? line.unit === fixedUnit
      : line.unit === "oz" || line.unit === "lb")
  );
}
