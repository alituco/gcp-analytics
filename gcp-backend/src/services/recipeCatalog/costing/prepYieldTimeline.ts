import { physicalQuantity } from "./recipeCostHistory";

export type BatchYield = {
  batchYieldOz: number | null;
  batchYieldFlOz?: number | null;
};

type FormulaLine = {
  ingredientId: string | null;
  subRecipeId?: string | null;
  childId?: string | null;
  quantity: string | number | null;
  unit: string | null;
  purchasePortion?: {
    ingredientId: string;
    unit: string;
    quantity: number;
  } | null;
};

function amount(quantity: FormulaLine["quantity"], unit: FormulaLine["unit"]) {
  const normalized = physicalQuantity(quantity, unit);
  if (normalized) return [normalized.quantity, normalized.unit];
  const numeric = quantity === null || quantity === "" ? NaN : Number(quantity);
  return [
    Number.isFinite(numeric) ? numeric : quantity,
    unit?.trim().toLowerCase() ?? null,
  ];
}

/** A rename or line reorder does not change a batch. A different ingredient,
 * quantity, or explicit purchase portion can change the finished output. */
export function prepFormulationKey(
  kind: string,
  lines: readonly FormulaLine[],
) {
  const ingredients = lines.map((line) => {
    const portion = line.purchasePortion;
    return JSON.stringify([
      line.ingredientId,
      line.subRecipeId ?? line.childId ?? null,
      amount(line.quantity, line.unit),
      portion
        ? [portion.ingredientId, amount(portion.quantity, portion.unit)]
        : null,
    ]);
  });
  return JSON.stringify([kind, ingredients.sort()]);
}

/** Timeline is effective-date descending, latest write first for ties. Use the
 * latest measured yield across the uninterrupted run of this formulation. */
export function resolvedBatchYield<T>(
  timeline: readonly T[],
  selected: T,
  effectiveDate: (version: T) => string | null,
  yieldOf: (version: T) => BatchYield,
  formulationKey: (version: T) => string,
  writeOrder?: (version: T) => number,
): BatchYield {
  const visible = timeline.filter(
    (v, i) => i === 0 || effectiveDate(v) !== effectiveDate(timeline[i - 1]),
  );
  const index = visible.indexOf(selected);
  const output = (version: T): BatchYield => {
    const { batchYieldOz, batchYieldFlOz } = yieldOf(version);
    return { batchYieldOz, batchYieldFlOz: batchYieldFlOz ?? null };
  };
  if (index < 0 || visible.length === 1) return output(selected);
  const key = formulationKey(selected);
  let newest = index;
  const order = (i: number) => (writeOrder ? writeOrder(visible[i]) : -i);
  const consider = (i: number) => {
    if (order(i) > order(newest)) newest = i;
  };
  for (let i = index - 1; i >= 0 && formulationKey(visible[i]) === key; i--)
    consider(i);
  for (
    let i = index + 1;
    i < visible.length && formulationKey(visible[i]) === key;
    i++
  )
    consider(i);
  // Saving an empty yield deliberately withdraws it, just as saving a
  // corrected amount replaces the old one for this batch formula.
  return output(visible[newest]);
}
