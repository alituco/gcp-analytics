import type {
  HotColdAggregate,
  HotColdMeasure,
  HotColdMetric,
  HotColdStoreOption,
} from "../api/types";

export function mergeStoreOptions(
  current: readonly HotColdStoreOption[],
  incoming: readonly HotColdStoreOption[],
): HotColdStoreOption[] {
  const byId = new Map(current.map((store) => [store.storeId, store]));
  for (const store of incoming) byId.set(store.storeId, store);
  return [...byId.values()].sort((left, right) =>
    left.storeName.localeCompare(right.storeName),
  );
}

export function metricValue(
  metric: HotColdMetric,
  measure: HotColdMeasure,
): number {
  return measure === "quantity" ? metric.quantity : metric.netSales;
}

export function classifiedTotal(
  aggregate: HotColdAggregate,
  measure: HotColdMeasure,
): number {
  return (
    metricValue(aggregate.hot, measure) + metricValue(aggregate.cold, measure)
  );
}

export function displayClassifiedTotal(
  aggregate: HotColdAggregate,
  measure: HotColdMeasure,
): number {
  return (
    Math.max(0, metricValue(aggregate.hot, measure)) +
    Math.max(0, metricValue(aggregate.cold, measure))
  );
}

export function hasClassifiedActivity(
  aggregate: HotColdAggregate,
  measure: HotColdMeasure,
): boolean {
  return (
    metricValue(aggregate.hot, measure) !== 0 ||
    metricValue(aggregate.cold, measure) !== 0
  );
}

export function classifiedShare(
  aggregate: HotColdAggregate,
  side: "hot" | "cold",
  measure: HotColdMeasure,
): number {
  const total = displayClassifiedTotal(aggregate, measure);
  const value = Math.max(0, metricValue(aggregate[side], measure));
  return total > 0 ? (value / total) * 100 : 0;
}

export function unclassifiedQuantityShare(aggregate: HotColdAggregate): number {
  const hot = Math.max(0, aggregate.hot.quantity);
  const cold = Math.max(0, aggregate.cold.quantity);
  const unknown = Math.max(0, aggregate.unclassified.quantity);
  const total = hot + cold + unknown;
  return total > 0 ? (unknown / total) * 100 : 0;
}

export function percentagePointDelta(
  current: HotColdAggregate,
  prior: HotColdAggregate | null,
  measure: HotColdMeasure,
): number | null {
  if (!prior || displayClassifiedTotal(prior, measure) <= 0) return null;
  return (
    classifiedShare(current, "cold", measure) -
    classifiedShare(prior, "cold", measure)
  );
}

export function splitKind(
  aggregate: HotColdAggregate,
): "both" | "hot" | "cold" | "empty" {
  const hot = aggregate.hot.quantity !== 0 || aggregate.hot.netSales !== 0;
  const cold = aggregate.cold.quantity !== 0 || aggregate.cold.netSales !== 0;
  if (hot && cold) return "both";
  if (hot) return "hot";
  if (cold) return "cold";
  return "empty";
}

export function formatWeekRange(weekStart: string, weekEnd: string): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return `${formatter.format(new Date(`${weekStart}T00:00:00Z`))} – ${formatter.format(
    new Date(`${weekEnd}T00:00:00Z`),
  )}`;
}

export function formatMeasure(value: number, measure: HotColdMeasure): string {
  if (measure === "netSales") {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(value);
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(
    value,
  );
}
