import type { PoolClient } from "pg";
import { workbookReviewsForDate } from "./workbookReviews";
import {
  physicalQuantity,
  type HistoryComponent,
  type HistoryRecipe,
} from "./costing/recipeCostHistory";

export type RecipeUnit = "ea" | "oz" | "fl oz";
export type RecipeUnitConversion = {
  ingredientId: string;
  sourceUnit: RecipeUnit;
  purchaseUnit: RecipeUnit;
  /** Purchase units in one source unit. */
  quantity: number;
  effectiveDate: string;
  recordedAt?: number;
  reviewKind?: "measurement" | "workbook_unit";
  /** Older measurements applied ingredient-wide. New reviews identify each workbook line. */
  reviewedMembers?: Record<
    string,
    { sourceQuantity: number; rule?: string }
  > | null;
};

export async function listRecipeUnitConversions(
  db: Pick<PoolClient, "query">,
  brand: string,
  ingredientIds?: readonly string[],
): Promise<RecipeUnitConversion[]> {
  if (brand !== "mooyah" || ingredientIds?.length === 0) return [];
  const result = await db.query<RecipeUnitConversion>(
    `SELECT ingredient_id AS "ingredientId", source_unit AS "sourceUnit",
       purchase_unit AS "purchaseUnit", quantity::float8 AS quantity, effective_date::text AS "effectiveDate",
       review_kind AS "reviewKind", reviewed_members AS "reviewedMembers", EXTRACT(EPOCH FROM recorded_at)::float8 AS "recordedAt"
     FROM recipe_catalog.recipe_unit_conversions WHERE brand_key=$1${ingredientIds ? " AND ingredient_id=ANY($2::uuid[])" : ""}
     ORDER BY effective_date DESC, recorded_at DESC, review_revision DESC`,
    ingredientIds ? [brand, ingredientIds] : [brand],
  );
  return result.rows;
}

/** Only direct, positive portions in comparable physical units share a measurement.
 * A measured or individually allocated line always keeps its own costing. */
export function sharedConversionSource(line: HistoryComponent) {
  if (
    !line.ingredientId ||
    line.childId ||
    line.sharedSourceIneligible ||
    line.portionConfirmed ||
    line.purchasePortion ||
    line.evidence?.opsConfirmedAllocation ||
    line.evidence?.runtimeDrinkContentLink ||
    line.evidence?.estimatedServingAllocation
  )
    return null;
  const source = physicalQuantity(line.sourceQuantity, line.sourceUnit);
  if (!source || source.quantity <= 0) return null;
  // Scoped assumptions can change the per-serving amount. Keep their individual review.
  const current = physicalQuantity(line.quantity, line.unit);
  if (
    current &&
    current.unit === source.unit &&
    current.quantity !== source.quantity
  )
    return null;
  const units = { each: "ea", lb: "oz", "fl oz": "fl oz" } as const;
  return {
    unit: units[source.unit],
    quantity: source.quantity * (source.unit === "lb" ? 16 : 1),
  };
}

export const workbookOunceRule = "workbook-ounce-basis/v1";

export function workbookOunceQuantity(line: HistoryComponent) {
  if (
    line.sourceUnit !== "oz" ||
    line.unit !== "oz" ||
    line.evidence?.acceptedQuantity ||
    line.calculatedForCosting
  )
    return null;
  const source = sharedConversionSource(line);
  return source?.unit === "oz" && Number(line.quantity) === source.quantity
    ? source.quantity
    : null;
}

/** A source-specific interpretation changes the unit label, independently of any serving allowance. */
export function workbookUnitInterpretation(line: HistoryComponent): {
  sourceUnit: RecipeUnit;
  unit: RecipeUnit;
  quantity: number;
  rule: string;
} | null {
  const rule = line.evidence?.acceptedQuantity;
  if (
    !line.ingredientId ||
    line.childId ||
    line.portionConfirmed ||
    line.purchasePortion ||
    line.sharedSourceIneligible ||
    !rule ||
    typeof rule.id !== "string" ||
    typeof rule.version !== "string" ||
    !rule.id ||
    !rule.version ||
    line.ingredientSourceId !== rule.ingredientId ||
    line.sourceUnit !== rule.sourceUnit ||
    line.unit !== rule.unit ||
    line.sourceUnit === line.unit ||
    !(
      line.sourceUnit === "oz" ||
      line.sourceUnit === "fl oz" ||
      line.sourceUnit === "ea"
    ) ||
    !(line.unit === "oz" || line.unit === "fl oz" || line.unit === "ea")
  )
    return null;
  const quantity = Number(line.sourceQuantity);
  if (
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    quantity !== Number(rule.quantity)
  )
    return null;
  return {
    sourceUnit: line.sourceUnit,
    unit: line.unit,
    quantity,
    rule: rule.id + "/" + rule.version,
  };
}

export function applyRecipeUnitConversions(
  recipes: HistoryRecipe[],
  conversions: RecipeUnitConversion[],
  date: string,
): HistoryRecipe[] {
  // Pick the latest applicable review *for the line*. A subsequent review of a different
  // set of recipes for this ingredient must not erase an earlier group's measurement.
  const byIngredient = new Map<string, RecipeUnitConversion[]>();
  for (const entry of workbookReviewsForDate(conversions, date)) {
    const entries = byIngredient.get(entry.ingredientId) ?? [];
    entries.push(entry);
    byIngredient.set(entry.ingredientId, entries);
  }
  if (!byIngredient.size) return recipes;
  return recipes.map((recipe) => {
    let changed = false;
    const components = recipe.components.map((line) => {
      const entries = line.ingredientId && byIngredient.get(line.ingredientId);
      if (!entries) return line;
      const key = `portion:${recipe.id}:${line.id}`;
      const source = sharedConversionSource(line);
      const interpretation = workbookUnitInterpretation(line);
      for (const entry of entries) {
        if (
          (line.workbookEntryEndsOn &&
            entry.effectiveDate >= line.workbookEntryEndsOn) ||
          (entry.reviewedMembers &&
            line.workbookEntryStartsOn &&
            entry.effectiveDate < line.workbookEntryStartsOn)
        )
          continue;
        const member = entry.reviewedMembers?.[key];
        if (member?.rule === workbookOunceRule) {
          if (
            entry.reviewKind === "workbook_unit" &&
            entry.sourceUnit === "oz" &&
            entry.quantity === 1 &&
            (entry.purchaseUnit === "oz" || entry.purchaseUnit === "fl oz") &&
            workbookOunceQuantity(line) === member.sourceQuantity
          ) {
            changed = true;
            return {
              ...line,
              unit: entry.purchaseUnit,
              workbookUnitConfirmed: true,
            };
          }
          continue;
        }
        if (entry.reviewKind === "workbook_unit" || member?.rule) {
          if (
            !interpretation ||
            member?.rule !== interpretation.rule ||
            member.sourceQuantity !== interpretation.quantity ||
            entry.sourceUnit !== interpretation.sourceUnit ||
            entry.purchaseUnit !== interpretation.unit
          )
            continue;
          if (entry.reviewKind === "workbook_unit") {
            if (entry.quantity !== 1) continue;
            changed = true;
            return { ...line, workbookUnitConfirmed: true };
          }
          // Some recipes cost a separately calculated physical amount (e.g. a
          // prepared drink including refills). That amount is already in the
          // purchase unit. Only the raw workbook weight needs the measured ratio.
          const allocated =
            line.calculatedForCosting &&
            line.evidence?.estimatedServingAllocation;
          const quantity = allocated
            ? Number(line.quantity)
            : interpretation.quantity * entry.quantity;
          if (!Number.isFinite(quantity) || quantity <= 0) continue;
          changed = true;
          return {
            ...line,
            purchasePortion: {
              ingredientId: entry.ingredientId,
              unit: entry.purchaseUnit,
              quantity,
            },
            sharedConversion: entry,
          };
        } else if (
          source &&
          source.unit === entry.sourceUnit &&
          (!entry.reviewedMembers || member?.sourceQuantity === source.quantity)
        ) {
          changed = true;
          return {
            ...line,
            purchasePortion: {
              ingredientId: entry.ingredientId,
              unit: entry.purchaseUnit,
              quantity: source.quantity * entry.quantity,
            },
            sharedConversion: entry,
          };
        }
      }
      return line;
    });
    return changed ? { ...recipe, components } : recipe;
  });
}
