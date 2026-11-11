import type {
  DataValidationStoreComparison,
  ValidationMetric,
} from "./api/types";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function validationMoney(value: number | null): string {
  return value === null ? "Unavailable" : money.format(value / 100);
}

export function validationSalesPresentation(metric: ValidationMetric): {
  value: string;
  originalValue: string;
  caption: string;
} {
  if (metric.availability === "no_reference") {
    const hasHistory = metric.historicalStoreDays > 0;
    return {
      value: validationMoney(
        hasHistory ? metric.historicalAdjustedSalesCents : null,
      ),
      originalValue: validationMoney(
        hasHistory ? metric.historicalOriginalSalesCents : null,
      ),
      caption: `Historical only · ${count.format(metric.historicalStoreDays)} source store-days`,
    };
  }
  const coverage =
    metric.expectedStoreDays === 0
      ? "No activity expected"
      : `${count.format(metric.coveredPositiveStoreDays)} / ${count.format(metric.expectedStoreDays)} active store-days matched`;
  return {
    value: validationMoney(
      metric.availability === "unavailable" ? null : metric.adjustedSalesCents,
    ),
    originalValue: validationMoney(
      metric.availability === "unavailable" ? null : metric.originalSalesCents,
    ),
    caption:
      metric.availability === "partial"
        ? `Partial total · ${coverage}`
        : coverage,
  };
}

export function validationComparisonText(
  metric: ValidationMetric,
  value: number | null,
  kind: "money" | "percent",
  digits = 3,
): string {
  if (metric.availability === "no_reference") return "—";
  if (metric.availability !== "complete" || value === null)
    return "Unavailable";
  return kind === "money"
    ? validationMoney(value)
    : `${value.toFixed(digits)}%`;
}

export function validationComparisonReason(metric: ValidationMetric): string {
  if (metric.availability === "no_reference") return "No independent reference";
  if (metric.expectedStoreDays === 0) return "No activity expected";
  return "Requires complete comparison coverage";
}

export function validationHistoricalRows(metric: ValidationMetric): string {
  if (
    metric.availability === "unavailable" ||
    metric.historicalStoreDays === 0
  ) {
    return "Unavailable";
  }
  return count.format(metric.historicalRows);
}

export function validationStoreBreakdown(
  stores: DataValidationStoreComparison[],
  mode: "checks" | "items",
) {
  const unavailable = stores.filter(
    (store) =>
      !store[mode].sourcePresent &&
      (store.referenceSalesCents !== 0 || store.referenceTransactions !== 0),
  );
  const observed = stores
    .filter((store) => store[mode].sourcePresent)
    .map((store) => {
      const metric = store[mode];
      return {
        ...store,
        salesShortfallCents:
          metric.differenceCents === null
            ? null
            : Math.max(0, -metric.differenceCents),
        rowShortfall:
          metric.rowDifference === null
            ? null
            : Math.max(0, -metric.rowDifference),
      };
    })
    .filter(
      (store) =>
        (store.salesShortfallCents ?? 0) > 0 || (store.rowShortfall ?? 0) > 0,
    )
    .sort(
      (a, b) =>
        (b.salesShortfallCents ?? 0) - (a.salesShortfallCents ?? 0) ||
        (b.rowShortfall ?? 0) - (a.rowShortfall ?? 0) ||
        a.storeId.localeCompare(b.storeId),
    );
  return {
    unavailable,
    observed,
    salesShortfallCents: observed.reduce(
      (total, store) => total + (store.salesShortfallCents ?? 0),
      0,
    ),
    rowShortfall: observed.reduce(
      (total, store) => total + (store.rowShortfall ?? 0),
      0,
    ),
    salesOverageCents: stores.reduce(
      (total, store) =>
        total +
        (store[mode].sourcePresent
          ? Math.max(0, store[mode].differenceCents ?? 0)
          : 0),
      0,
    ),
  };
}
