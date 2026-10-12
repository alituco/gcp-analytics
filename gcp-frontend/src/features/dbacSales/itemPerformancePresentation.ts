import type { DbacItem } from "./types";
import { itemLabel, percentChange } from "./utils";

function known(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

export type ItemPerformanceSort = {
  column: "quantity" | "comparisonQuantity" | "change";
  direction: "asc" | "desc";
};

function comparisonValue(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  return known(current) && known(previous) && current >= 0 && previous > 0
    ? percentChange(current, previous)
    : null;
}

/** Keep pack sizes and custom items distinct; adjustments are not products. */
export function rankedPerformanceItems(
  items: DbacItem[],
  search: string,
  sort: ItemPerformanceSort = { column: "quantity", direction: "desc" },
  comparisonAvailable = true,
): DbacItem[] {
  const query = search.trim().toLocaleLowerCase();
  const value = (item: DbacItem) =>
    sort.column === "quantity"
      ? item.quantity
      : !comparisonAvailable
        ? null
        : sort.column === "comparisonQuantity"
          ? item.comparisonQuantity
          : comparisonValue(item.quantity, item.comparisonQuantity);
  return items
    .filter(
      (item) =>
        item.id !== "financial:adjustments" &&
        (!query ||
          `${itemLabel(item)} ${item.sku ?? ""}`
            .toLocaleLowerCase()
            .includes(query)),
    )
    .sort((a, b) => {
      const aValue = value(a);
      const bValue = value(b);
      const aKnown = known(aValue);
      const bKnown = known(bValue);
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      return (
        (aKnown && bKnown
          ? (aValue - bValue) * (sort.direction === "asc" ? 1 : -1)
          : 0) ||
        itemLabel(a).localeCompare(itemLabel(b)) ||
        a.id.localeCompare(b.id)
      );
    });
}

export function unitComparison(
  current: number | null | undefined,
  previous: number | null | undefined,
): { label: string; direction: "up" | "down" | "flat"; description: string } {
  if (!known(current) || !known(previous))
    return {
      label: "—",
      direction: "flat",
      description: "Last-year comparison unavailable",
    };
  if (previous === 0)
    return {
      label: current > 0 ? "No prior units" : "—",
      direction: "flat",
      description:
        current === 0
          ? "No net units in either period"
          : "No net units last year",
    };
  if (current < 0 || previous < 0)
    return {
      label: "—",
      direction: "flat",
      description: "Percentage comparison unavailable for negative net units",
    };
  const change = comparisonValue(current, previous)!;
  return {
    label: `${change > 0 ? "▲ " : change < 0 ? "▼ " : ""}${Math.abs(change).toFixed(1)}%`,
    direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
    description: "Change in net units versus the same period last year",
  };
}
