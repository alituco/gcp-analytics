import approved from "./scopedPattyCountEstimates.v1.json";
import type {
  HistoryRecipe,
  MonthlyPurchase,
} from "../../costing/recipeCostHistory";

export const scopedPattyStores = [
  ...new Set(approved.rules.flatMap((rule) => rule.storeLabels)),
];
export const scopedPattySkus = approved.products.map((product) => product.sku);
export type ScopedPattySourceRow = {
  date: string;
  store_id: string;
  sku: string;
  supplier: string | null;
  dc: string;
  pack: string | null;
  status: string;
  spend: string | null;
  cases: string | null;
  reported_case_price: string | null;
  description: string | null;
  upc: string | null;
};
const normalized = (value: string) =>
  value.trim().toUpperCase().replace(/\s+/g, " ");

/** A held source row can support only this reviewed store/product count estimate. */
export function scopedPattyPurchase(
  row: ScopedPattySourceRow,
  ingredientId: string,
): MonthlyPurchase | null {
  const rule = approved.rules.find(
    (candidate) =>
      candidate.storeLabels.includes(row.store_id) &&
      candidate.supplierSkus.includes(row.sku),
  );
  const product = approved.products.find(
    (candidate) => candidate.sku === row.sku,
  );
  const pack = /^\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*OZ\s*$/i.exec(
    row.pack ?? "",
  );
  const spend = Number(row.spend),
    cases = Number(row.cases),
    reported = Number(row.reported_case_price);
  if (
    !rule ||
    !product ||
    row.supplier !== "Sysco" ||
    !/^SYSCO\b/i.test(row.dc) ||
    !["eligible", "unmatched_product", "pack_unverified"].includes(
      row.status,
    ) ||
    !pack ||
    Number(pack[1]) !== Number(product.pattiesPerCase) ||
    Number(pack[2]) !== Number(product.pattyWeightOz) ||
    normalized(row.description ?? "") !== product.description ||
    !/^\d{12,14}$/.test(row.upc ?? "") ||
    row.upc!.padStart(14, "0") !== product.gtin ||
    !Number.isFinite(spend) ||
    !Number.isFinite(cases) ||
    !Number.isFinite(reported) ||
    spend <= 0 ||
    cases <= 0 ||
    reported <= 0 ||
    Math.abs(spend / cases - reported) > 0.011
  )
    return null;
  return {
    ingredient_id: ingredientId,
    product_id: `scoped-patty:Sysco:${row.sku}`,
    scoped_patty_sku: row.sku,
    scoped_patty_rule: rule.id,
    date: row.date,
    month: row.date.slice(0, 7),
    store_id: row.store_id,
    pack: row.pack!,
    spend: row.spend!,
    cases: row.cases!,
  };
}

export function isScopedPattyRecipe(recipe: HistoryRecipe): boolean {
  const line = recipe.components[0];
  return (
    recipe.kind === "menu" &&
    approved.rules.some((rule) =>
      rule.menuRecipeIds.includes(recipe.sourceId),
    ) &&
    recipe.components.length === 1 &&
    Boolean(line.ingredientId) &&
    !line.childId &&
    line.ingredientSourceId === "1008" &&
    (line.sourceUnit ?? line.unit) === "oz" &&
    line.unit === "oz" &&
    Number(line.sourceQuantity ?? line.quantity) === 3.8 &&
    Number(line.quantity) === 3.8
  );
}

/** Synthetic 3.8-oz equivalents apply only inside the two approved single-patty calculations. */
export function applyScopedPattyCountEstimates<
  T extends MonthlyPurchase & { date: string },
>(recipe: HistoryRecipe, rows: T[]): T[] {
  const ordinary = rows.filter((row) => !row.scoped_patty_sku);
  if (!isScopedPattyRecipe(recipe)) return ordinary;
  const scoped = rows.flatMap((row) => {
    if (!row.scoped_patty_sku) return [];
    const rule = approved.rules.find(
      (candidate) =>
        candidate.id === row.scoped_patty_rule &&
        candidate.storeLabels.includes(row.store_id) &&
        candidate.supplierSkus.includes(row.scoped_patty_sku!),
    );
    const product = approved.products.find(
      (candidate) => candidate.sku === row.scoped_patty_sku,
    );
    if (
      !rule ||
      !product ||
      row.ingredient_id !== recipe.components[0].ingredientId
    )
      return [];
    return [
      {
        ...row,
        costing_pack: `${product.pattiesPerCase} x ${rule.recipeWeightOz} OZ`,
        conversion_reason: `Assumption — Ops pending: ${rule.averageNote} Store ${rule.storeId}, recipes #213/#593 only; latest observed approved SKU prices replace the historical reference prices. (${rule.id})`,
      },
    ];
  });
  const replacedStores = new Set(scoped.map((row) => row.store_id));
  return [
    ...ordinary.filter(
      (row) =>
        row.ingredient_id !== recipe.components[0].ingredientId ||
        !replacedStores.has(row.store_id),
    ),
    ...scoped,
  ];
}
