import type { PriceHistoryMetric } from "../reciprofityRecipes/components/PriceHistoryChart";
import { componentQuantity, costingNotes } from "./catalogDisplay";
import type { CatalogHistoricalCost, CatalogRecipeCostHistory } from "./types";

type Month = CatalogRecipeCostHistory["histories"][number]["months"][number];

export function recipeComponentQuantityLabel(
  quantity: string | null,
  unit: string | null,
) {
  if (quantity === null || quantity.trim() === "")
    return componentQuantity(quantity, unit);
  const numeric = Number(quantity);
  return componentQuantity(
    Number.isFinite(numeric)
      ? numeric.toLocaleString("en-US", {
          useGrouping: false,
          maximumSignificantDigits: 12,
        })
      : quantity,
    unit,
  );
}

export function acceptedComponentQuantity(
  historicalCost: CatalogHistoricalCost["componentCosts"][number] | undefined,
) {
  if (
    historicalCost?.recipeQuantity == null ||
    historicalCost.recipeUnit == null
  )
    return null;
  const quantity = Number(historicalCost.recipeQuantity);
  return {
    // Computed quantities can contain binary float noise. This is display only;
    // preserve source text and leave the cost calculation untouched.
    quantity: Number.isFinite(quantity)
      ? quantity.toLocaleString("en-US", {
          useGrouping: false,
          maximumSignificantDigits: 12,
        })
      : historicalCost.recipeQuantity,
    unit: historicalCost.recipeUnit,
  };
}

export function hasFullRecipeCost(month: Month): boolean {
  return month.complete && month.total !== null && Number.isFinite(month.total);
}

function monthEnd(month: string): string {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}

function priceDates(month: Month): string {
  const priced = month.lines.filter((line) => line.cost !== null);
  const starts = priced
    .flatMap((line) => (line.priceStart ? [line.priceStart] : []))
    .sort();
  const ends = priced
    .flatMap((line) => (line.priceEnd ? [line.priceEnd] : []))
    .sort();
  const first = starts[0];
  const last = ends.at(-1);
  const dates =
    first && last
      ? ` · Purchase dates: ${first === last ? first : `${first}–${last}`}`
      : "";
  return (
    dates +
    (priced.some((line) => line.carriedForward)
      ? " · Includes carried-forward prices"
      : "")
  );
}

function costEvidence(month: Month): string {
  const measurements = costingNotes(month.opsConfirmations);
  return measurements.length ? " · " + measurements.join(" · ") : "";
}

export function fullRecipeCostHistoryMetric(
  months: Month[],
  scope: CatalogRecipeCostHistory["scope"],
  isDrinkServing = false,
): PriceHistoryMetric {
  return {
    key: "recipe-total",
    label: "Estimated full recipe cost",
    unit:
      scope === "prep_batch"
        ? isDrinkServing
          ? "serving"
          : "batch"
        : "recipe",
    preserveGaps: true,
    note: "Latest available purchase prices at each month-end or the source cutoff for a partial month. Earlier prices carry forward across years; future prices are never used.",
    points: months.map((month) => ({
      id: month.month,
      date: month.asOf?.startsWith(`${month.month}-`)
        ? month.asOf
        : monthEnd(month.month),
      value: hasFullRecipeCost(month) ? month.total : null,
      description: hasFullRecipeCost(month)
        ? `${month.pricedInputs} inputs priced${priceDates(month)}${costEvidence(month)}`
        : `Incomplete: ${month.missing.join("; ")}${costEvidence(month)}`,
    })),
  };
}
