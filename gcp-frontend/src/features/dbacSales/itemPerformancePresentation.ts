import type { DbacItem } from "./types";
import { itemLabel, percentChange } from "./utils";

function known(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

/** Keep pack sizes and custom items distinct; adjustments are not products. */
export function rankedPerformanceItems(
  items: DbacItem[],
  search: string,
): DbacItem[] {
  const query = search.trim().toLocaleLowerCase();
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
      const aKnown = known(a.quantity);
      const bKnown = known(b.quantity);
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      return (
        (aKnown && bKnown ? b.quantity! - a.quantity! : 0) ||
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
  const change = percentChange(current, previous)!;
  return {
    label: `${change > 0 ? "▲ " : change < 0 ? "▼ " : ""}${Math.abs(change).toFixed(1)}%`,
    direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
    description: "Change in net units versus the same period last year",
  };
}
