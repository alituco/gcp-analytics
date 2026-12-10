import type { PoolClient } from "pg";
import { workbookReviewsForDate } from "./workbookReviews";
import tractorPolicy from "./rules/drinks/tractorServingEstimate.v1.json";
import type {
  HistoryComponent,
  HistoryRecipe,
} from "./costing/recipeCostHistory";

export function isPrepBatchReviewUnit(unit: unknown): unit is "oz" | "fl oz" {
  return unit === "oz" || unit === "fl oz";
}

export type PrepBatchSource = { sourceQuantity: number; basis: string };

export type PrepBatchMeasurement = {
  prepId: string;
  /** Older reviews may record one whole batch. */
  unit: "batch" | "oz" | "fl oz";
  /** Amount of prepared product represented by one workbook Batch. */
  quantity: number;
  effectiveDate: string;
  recordedAt?: number;
  reviewedMembers?: Record<string, PrepBatchSource> | null;
};

export async function listPrepBatchMeasurements(
  db: Pick<PoolClient, "query">,
  brand: string,
  prepIds: string[],
): Promise<PrepBatchMeasurement[]> {
  if (brand !== "mooyah" || !prepIds.length) return [];
  const result = await db.query<PrepBatchMeasurement>(
    `SELECT prep_id AS "prepId", unit, quantity::float8 AS quantity, effective_date::text AS "effectiveDate", reviewed_members AS "reviewedMembers", EXTRACT(EPOCH FROM recorded_at)::float8 AS "recordedAt"
     FROM recipe_catalog.prep_batch_measurements WHERE brand_key=$1 AND prep_id=ANY($2::uuid[])
     ORDER BY effective_date DESC, recorded_at DESC, review_revision DESC`,
    [brand, prepIds],
  );
  return result.rows;
}

const tractorPreps = new Set(
  tractorPolicy.batches.map((batch) => batch.prepId),
);

// SOURCE-01 in the Ops workbook review identifies this as the wrong linked
// prep. Measuring the unsweet tea would not resolve the lemonade recipe.
export function hasIncorrectWorkbookPrep(
  parent: HistoryRecipe,
  line: HistoryComponent,
  child: HistoryRecipe,
) {
  return (
    parent.kind === "menu" &&
    parent.sourceId === "585" &&
    child.kind === "prep" &&
    child.sourceId === "2034" &&
    line.childId === child.id &&
    !line.ingredientId &&
    line.sourceUnit?.trim().toLowerCase() === "batch" &&
    line.unit?.trim().toLowerCase() === "batch" &&
    Number(line.sourceQuantity) === 128 &&
    Number(line.quantity) === 128
  );
}

/** A Batch factor applies only when the workbook quantity scales a prepared
 * portion. Serving allowances and weighted concentrate allocations are
 * separate decisions, even when the workbook spells both units "BATCH". */
export function prepBatchReviewSource(
  parent: HistoryRecipe,
  line: HistoryComponent,
  child: HistoryRecipe,
): PrepBatchSource | null {
  if (
    child.kind !== "prep" ||
    line.childId !== child.id ||
    line.ingredientId ||
    line.sourceUnit?.trim().toLowerCase() !== "batch" ||
    line.sharedSourceIneligible ||
    line.portionConfirmed ||
    line.purchasePortion ||
    line.evidence?.runtimeDrinkContentLink ||
    line.evidence?.sourceWholePrepAllocation ||
    line.evidence?.opsConfirmedAllocation ||
    line.evidence?.estimatedServingAllocation ||
    line.evidence?.acceptedQuantity ||
    line.evidence?.allocationFraction != null ||
    // The costing graph for a single recipe can omit other Tractor recipes
    // needed to activate its rule. Still preserve their source definitions.
    tractorPreps.has(child.sourceId) ||
    hasIncorrectWorkbookPrep(parent, line, child)
  )
    return null;
  const sourceQuantity = Number(line.sourceQuantity);
  if (
    !Number.isFinite(sourceQuantity) ||
    sourceQuantity <= 0 ||
    line.unit?.trim().toLowerCase() !== "batch" ||
    Number(line.quantity) !== sourceQuantity
  )
    return null;
  const rule = line.evidence?.acceptedAllocation;
  if (!rule) return { sourceQuantity, basis: "workbook" };
  const id = rule.ruleId ?? rule.id;
  if (
    !id ||
    rule.prepId !== child.sourceId ||
    typeof rule.sourceRecipeUnit !== "string" ||
    rule.sourceRecipeUnit.toLowerCase() !== "batch" ||
    !(Number(rule.flOzPerRecipeUnit) > 0)
  )
    return null;
  return { sourceQuantity, basis: id };
}

export function applyPrepBatchMeasurements(
  recipes: HistoryRecipe[],
  measurements: readonly PrepBatchMeasurement[],
  date: string,
): HistoryRecipe[] {
  const active = new Map<string, PrepBatchMeasurement[]>();
  for (const entry of workbookReviewsForDate(measurements, date)) {
    const entries = active.get(entry.prepId) ?? [];
    entries.push(entry);
    active.set(entry.prepId, entries);
  }
  if (!active.size) return recipes;
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  return recipes.map((recipe) => ({
    ...recipe,
    components: recipe.components.map((line) => {
      const entries = line.childId && active.get(line.childId);
      const child = line.childId && byId.get(line.childId);
      if (!entries || !child) return line;
      const source = prepBatchReviewSource(recipe, line, child);
      if (!source) return line;
      const key = `portion:${recipe.id}:${line.id}`;
      const entry = entries.find((e) => {
        if (
          line.workbookEntryEndsOn &&
          e.effectiveDate >= line.workbookEntryEndsOn
        )
          return false;
        if (!e.reviewedMembers) return true;
        if (
          line.workbookEntryStartsOn &&
          e.effectiveDate < line.workbookEntryStartsOn
        )
          return false;
        const reviewed = e.reviewedMembers[key];
        return (
          reviewed?.sourceQuantity === source.sourceQuantity &&
          reviewed.basis === source.basis
        );
      });
      if (!entry) return line;
      return {
        ...line,
        quantity: String(source.sourceQuantity * entry.quantity),
        unit: entry.unit,
        portionConfirmed: true,
        prepBatchMeasurement: entry,
        evidence: {},
      };
    }),
  }));
}
