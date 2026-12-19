import {
  readDailyComparisons,
  sumDailyComparisons,
  type DailyComparison,
} from "./dailyComparison";
import { useSharedSales, type SalesBrand } from "./dashboardSources";

// A combined dashboard can ask for the same range twice. Only reuse a read
// inside this request, where the access windows and selected stores are fixed.
export function dailyComparisonReader(
  brand: Exclude<SalesBrand, "mooyah">,
  scope?: number[],
) {
  const reads = new Map<string, Promise<DailyComparison[]>>();
  return (start: string, end: string) => {
    if (!useSharedSales(brand, "daily")) return undefined;
    const key = start + "/" + end;
    let rows = reads.get(key);
    if (!rows) {
      rows = readDailyComparisons(brand, start, end, scope);
      reads.set(key, rows);
    }
    return rows;
  };
}

type Totals = { netCents: number; checks: number };
type Comparison = ReturnType<typeof sumDailyComparisons>;

export function dailyKpiPeriod(current: Totals, basis: Comparison | Totals) {
  // The original readers still supply independent period totals on rollback.
  const comparison =
    "priorNetCents" in basis
      ? basis
      : {
          ...current,
          priorNetCents: basis.netCents,
          priorChecks: basis.checks,
          storeCount: 0,
        };
  return { current, comparison };
}

type Period = ReturnType<typeof dailyKpiPeriod>;

export function dailyChange(current: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((current - prior) / Math.abs(prior)) * 1000) / 10;
}

function average(netCents: number, checks: number) {
  return checks > 0 ? netCents / checks : 0;
}

function label({ comparison }: Period) {
  const count = comparison.storeCount;
  return count
    ? {
        comparisonLabel: `vs LY · ${count} matched ${count === 1 ? "store" : "stores"}`,
      }
    : {};
}

function salesCard(labelText: string, period: Period) {
  const { netCents, priorNetCents } = period.comparison;
  return {
    label: labelText,
    value: period.current.netCents / 100,
    previousValue: priorNetCents / 100,
    changePercent: dailyChange(netCents, priorNetCents),
    format: "currency" as const,
    ...label(period),
  };
}

// Headline values always include every reported date. Variances use only the
// eligible pairs, including the two traffic denominators for Average Check.
export function dailyKpiCards({
  system,
  sales,
  traffic = system,
  averageCheck = system,
  trafficLabel = "Total Checks",
  salesLabel = "Comp Sales",
}: {
  system: Period;
  sales: Period;
  traffic?: Period;
  averageCheck?: Period;
  trafficLabel?: string;
  salesLabel?: string;
}) {
  const { current, comparison } = averageCheck;
  const priorAverage = average(
    comparison.priorNetCents,
    comparison.priorChecks,
  );
  return [
    salesCard("Total System Sales", system),
    {
      label: trafficLabel,
      value: traffic.current.checks,
      previousValue: traffic.comparison.priorChecks,
      changePercent: dailyChange(
        traffic.comparison.checks,
        traffic.comparison.priorChecks,
      ),
      format: "number" as const,
      ...label(traffic),
    },
    {
      label: "Average Check",
      value: Math.round(average(current.netCents, current.checks)) / 100,
      previousValue: Math.round(priorAverage) / 100,
      changePercent:
        comparison.checks > 0
          ? dailyChange(
              average(comparison.netCents, comparison.checks),
              priorAverage,
            )
          : null,
      format: "currency" as const,
      ...label(averageCheck),
    },
    salesCard(salesLabel, sales),
  ];
}

export function comparisonsByStore(rows: DailyComparison[]) {
  const stores = new Map<string, DailyComparison[]>();
  for (const row of rows) {
    const list = stores.get(row.storeKey);
    if (list) list.push(row);
    else stores.set(row.storeKey, [row]);
  }
  const totals = new Map<string, Comparison>();
  for (const [key, days] of stores) totals.set(key, sumDailyComparisons(days));
  return totals;
}
