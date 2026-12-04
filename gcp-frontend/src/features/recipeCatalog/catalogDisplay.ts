import type { CatalogCostSummary, CatalogRecipeSummary } from "./types";

export type CatalogSortKey =
  | "name"
  | "sourceId"
  | "recipeType"
  | "cost"
  | "componentCount";
export type CatalogSortDirection = "asc" | "desc";

export function costTier(cost: CatalogCostSummary | null | undefined): number {
  return cost?.complete && cost.total !== null ? 0 : 1;
}

export function costStatusLabel(cost: CatalogCostSummary | null | undefined) {
  if (!cost) return "Cost unavailable";
  if (!cost.complete || cost.total === null) return "Incomplete cost";
  return null;
}

// Imported costing notes can include review labels alongside the actual measurements.
export function costingNote(text?: string | null): string {
  return (text ?? "")
    .trim()
    .replace(/^Assumption [—-] Ops pending\s*:?\s*/i, "")
    .replace(
      /^(?:(?:ops|operations)[ -]confirmed|confirmed by (?:ops|operations))(?: conversion| for this product and pack)?(?:\s*:\s*|[.!]?$)/i,
      "",
    )
    .replace(/(^|[.!?]\s+)(?:ops|operations) confirmed\s+/gi, "$1Records show ")
    .replace(/\ban (?:ops|operations)[ -]confirmed\b/gi, "a documented")
    .replace(
      /\b(?:ops|operations)[ -]confirmed\b|\bconfirmed by (?:ops|operations)\b/gi,
      "documented",
    )
    .replace(/\ban (?:ops|operations) confirmation\b/gi, "a measurement")
    .replace(/\b(?:ops|operations) confirmation(s?)\b/gi, "measurement$1")
    .trim();
}

export function costingNotes(notes: readonly string[] = []): string[] {
  return [...new Set(notes.map(costingNote).filter(Boolean))];
}

export function costAmount(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

export function costLineAmount(
  line: { cost: string | null; knownSubtotal?: string | null } | undefined,
): string {
  if (!line) return "—";
  if (line.cost !== null) return costAmount(line.cost);
  if (line.knownSubtotal !== null && line.knownSubtotal !== undefined)
    return `Known subtotal ${costAmount(line.knownSubtotal)}`;
  return "—";
}

export function parseCostLocation(
  value: string | string[] | undefined | null,
): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 160)
    return null;
  if (value.split("/").includes("..")) return null;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  return value;
}

export function parseCatalogId(
  value: string | string[] | undefined,
): string | null {
  if (typeof value !== "string") return null;
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null;
}

export function recipeTypeLabel(value: string): string {
  return value === "prep"
    ? "Prep recipe"
    : value === "menu"
      ? "Menu recipe"
      : "Recipe";
}

export function componentQuantity(
  quantity: string | null,
  unit: string | null,
): string {
  if (quantity === null || quantity.trim() === "") return "—";
  return [quantity, unit].filter(Boolean).join(" ");
}

export function costingQuantityDiffers(
  sourceQuantity: string | null,
  sourceUnit: string | null,
  costQuantity: string | null,
  costUnit: string | null,
): boolean {
  if (costQuantity === null) return false;
  const normalized = (value: string | null) =>
    value
      ?.trim()
      .replace(/^0+(?=\d)/, "")
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");
  return (
    normalized(sourceQuantity) !== normalized(costQuantity) ||
    (sourceUnit || "").trim().toLowerCase() !==
      (costUnit || "").trim().toLowerCase()
  );
}

export function filterCatalogRecipes(
  recipes: readonly CatalogRecipeSummary[],
  query: string,
  type: string,
  sortKey: CatalogSortKey,
  direction: CatalogSortDirection,
): CatalogRecipeSummary[] {
  const normalized = query.trim().toLocaleLowerCase().replace(/^#/, "");
  const sign = direction === "asc" ? 1 : -1;
  return recipes
    .filter((recipe) => {
      if (type !== "all" && recipe.recipeType !== type) return false;
      return (
        !normalized ||
        [recipe.name, recipe.sourceId, recipe.category].some((value) =>
          value?.toLocaleLowerCase().includes(normalized),
        )
      );
    })
    .sort((left, right) => {
      const tier = costTier(left.cost) - costTier(right.cost);
      if (tier) return tier;
      if (sortKey === "componentCount") {
        const pending =
          Number(!!left.componentCountPending) -
          Number(!!right.componentCountPending);
        if (pending) return pending;
      }
      const primary =
        sortKey === "cost"
          ? Number(left.cost?.total ?? left.cost?.knownSubtotal ?? 0) -
            Number(right.cost?.total ?? right.cost?.knownSubtotal ?? 0)
          : sortKey === "componentCount"
            ? left.componentCount - right.componentCount
            : String(left[sortKey]).localeCompare(
                String(right[sortKey]),
                undefined,
                {
                  numeric: true,
                  sensitivity: "base",
                },
              );
      return (
        (primary ||
          left.sourceId.localeCompare(right.sourceId, undefined, {
            numeric: true,
          })) * sign
      );
    });
}
