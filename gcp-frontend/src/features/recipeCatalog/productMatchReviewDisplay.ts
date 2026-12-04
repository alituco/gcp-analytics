import type {
  CatalogProductMatch,
  CatalogProductMatchIngredient,
  CatalogProductMatchListResponse,
  CatalogProductMatchReviewDecision,
} from "./types";

export type ProductMatchReviewFilter =
  | "all"
  | "unreviewed"
  | CatalogProductMatchReviewDecision;

export type ProductMatchReviewDraft = {
  decision: CatalogProductMatchReviewDecision | null;
  notes: string;
  expectedVersion: number;
};

export function productMatchReviewKey(ingredientId: string, productId: string) {
  return `${ingredientId}:${productId}`;
}

/** Rebase only after the reviewer explicitly refreshes the saved reviews. */
export function rebaseProductMatchReviewDrafts(
  drafts: Record<string, ProductMatchReviewDraft>,
  ingredients: CatalogProductMatchIngredient[],
): Record<string, ProductMatchReviewDraft> {
  const versions = new Map(
    ingredients.flatMap((ingredient) =>
      ingredient.products.map(
        (product) =>
          [
            productMatchReviewKey(ingredient.ingredientId, product.productId),
            product.review.version,
          ] as const,
      ),
    ),
  );
  return Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => [
      key,
      versions.has(key)
        ? { ...draft, expectedVersion: versions.get(key)! }
        : draft,
    ]),
  );
}

export function productMatchPriority(product: CatalogProductMatch): number {
  if (!product.review.decision)
    return product.matchKind === "ingredient_equivalent" ? 0 : 1;
  if (product.review.decision === "unsure") return 2;
  return 3;
}

function searchableProduct(product: CatalogProductMatch): string {
  return [
    product.name,
    product.supplier,
    product.sku,
    product.pack,
    product.purchaseEvidence?.description,
    product.purchaseEvidence?.manufacturer,
    product.purchaseEvidence?.brand,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function filterProductMatchIngredients(
  ingredients: CatalogProductMatchIngredient[],
  query: string,
  filter: ProductMatchReviewFilter,
  equivalentsOnly = false,
  retainedDrafts: Record<string, ProductMatchReviewDraft> = {},
): CatalogProductMatchIngredient[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return ingredients
    .map((ingredient) => {
      const ingredientText =
        `${ingredient.name} ${ingredient.sourceId}`.toLowerCase();
      const products = ingredient.products
        .filter((product) => {
          if (equivalentsOnly && product.matchKind !== "ingredient_equivalent")
            return false;
          const draft =
            retainedDrafts[
              productMatchReviewKey(ingredient.ingredientId, product.productId)
            ];
          const hasUnsavedDraft =
            draft &&
            (draft.decision !== product.review.decision ||
              draft.notes !== product.review.notes ||
              draft.expectedVersion !== product.review.version);
          // A refreshed conflict must stay visible so its retained draft can
          // be compared with the latest saved review and submitted again.
          if (
            filter === "unreviewed" &&
            product.review.decision &&
            !hasUnsavedDraft
          )
            return false;
          if (
            filter !== "all" &&
            filter !== "unreviewed" &&
            product.review.decision !== filter
          )
            return false;
          const text = `${ingredientText} ${searchableProduct(product)}`;
          return terms.every((term) => text.includes(term));
        })
        .sort(
          (a, b) =>
            productMatchPriority(a) - productMatchPriority(b) ||
            a.supplier.localeCompare(b.supplier) ||
            a.sku.localeCompare(b.sku),
        );
      return { ...ingredient, products };
    })
    .filter((ingredient) => ingredient.products.length > 0)
    .sort(
      (a, b) =>
        Math.min(...a.products.map(productMatchPriority)) -
          Math.min(...b.products.map(productMatchPriority)) ||
        a.name.localeCompare(b.name),
    );
}

export function productMatchReviewSummary(
  ingredients: CatalogProductMatchIngredient[],
): CatalogProductMatchListResponse["summary"] {
  const summary: CatalogProductMatchListResponse["summary"] = {
    ingredients: ingredients.length,
    links: 0,
    good: 0,
    bad: 0,
    unsure: 0,
    unreviewed: 0,
    equivalent: 0,
  };
  for (const ingredient of ingredients) {
    for (const product of ingredient.products) {
      summary.links += 1;
      if (product.matchKind === "ingredient_equivalent")
        summary.equivalent += 1;
      if (product.review.decision) summary[product.review.decision] += 1;
      else summary.unreviewed += 1;
    }
  }
  return summary;
}

export function productMatchDecisionLabel(
  decision: CatalogProductMatchReviewDecision | null,
): string {
  return decision === "good"
    ? "Good match"
    : decision === "bad"
      ? "Wrong match"
      : decision === "unsure"
        ? "Unsure"
        : "Not reviewed";
}

export function sourceReferenceLabel(source: {
  fileName: string;
  row?: number;
  label?: string;
}): string {
  const name = source.fileName.split(/[\\/]/).pop() || source.fileName;
  if (source.row) return `${name} · row ${source.row}`;
  return source.label || name;
}

export function safeProductMatchSourceUrl(value?: string): string | null {
  if (!value) return null;
  if (value.startsWith("/api/recipe-catalog/") && !/[\\\r\n]/.test(value))
    return value;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
      ? value
      : null;
  } catch {
    return null;
  }
}

export function productMatchTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}
