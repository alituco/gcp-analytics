import type {
  DbacFilters,
  DbacItem,
  DbacOrderSource,
  DbacSource,
} from "./types";

export const SOURCE_LABELS: Record<DbacSource | DbacOrderSource, string> = {
  all: "All",
  shop: "Shop",
  subscriptions: "Subscriptions",
  draft_orders: "Draft-created orders",
  other: "Other",
  unavailable: "Unavailable",
};

export function isFilterableSource(
  source: DbacOrderSource,
): source is Exclude<DbacSource, "all"> {
  return (
    source === "shop" || source === "subscriptions" || source === "draft_orders"
  );
}

export type DatePreset =
  | "1D"
  | "1W"
  | "1M"
  | "3M"
  | "YTD"
  | "1Y"
  | "ALL"
  | "Custom";
export type ItemMetric = "netSales" | "quantity";
export type ItemSort = "title" | "quantity" | "netSales" | "change";

export const DATE_PRESETS: DatePreset[] = [
  "1D",
  "1W",
  "1M",
  "3M",
  "YTD",
  "1Y",
  "ALL",
  "Custom",
];
export const PAYMENT_OPTIONS = [
  "paid",
  "pending",
  "authorized",
  "partially_paid",
  "partially_refunded",
  "refunded",
  "voided",
  "unknown",
] as const;

/** Calendar dates are evaluated in the shop's timezone, independent of the browser. */
export function todayInTimezone(
  now = new Date(),
  timezone = "America/Chicago",
): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function presetRange(
  preset: Exclude<DatePreset, "Custom">,
  end: string,
  firstOrderDate = "2024-01-01",
): Pick<DbacFilters, "start" | "end"> {
  const days: Partial<Record<DatePreset, number>> = {
    "1D": 1,
    "1W": 7,
    "1M": 30,
    "3M": 90,
    "1Y": 365,
  };
  const start =
    preset === "YTD"
      ? `${end.slice(0, 4)}-01-01`
      : preset === "ALL"
        ? firstOrderDate
        : shiftDays(end, -(days[preset]! - 1));
  return { start, end };
}

export function validDateRange(start: string, end: string): boolean {
  const valid = (s: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(`${s}T12:00:00Z`)) &&
    new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
  return valid(start) && valid(end) && start <= end;
}

export function formatMoney(
  value: number | null | undefined,
  currency: string | null = "USD",
  compact = false,
  fractionDigits = 2,
): string {
  if (value == null || !Number.isFinite(value) || !currency) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: compact ? 0 : fractionDigits,
    notation: compact ? "compact" : "standard",
  }).format(value);
}

export function formatQuantity(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value)
    ? "—"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
        value,
      );
}

export function formatShare(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value)
    ? "—"
    : `${(value * 100).toFixed(1)}%`;
}

export function formatDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
}

/** A missing or zero historical denominator must never become an invented growth rate. */
export function percentChange(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  if (
    current == null ||
    previous == null ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous === 0
  )
    return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function changeText(
  current: number | null | undefined,
  previous: number | null | undefined,
): string {
  const change = percentChange(current, previous);
  if (change == null)
    return previous === 0 && current != null && current !== 0
      ? "No prior sales"
      : "Comparison unavailable";
  return `${change > 0 ? "▲" : change < 0 ? "▼" : "—"} ${Math.abs(change).toFixed(1)}%`;
}

export function itemLabel(
  item: Pick<DbacItem, "title" | "variantTitle">,
): string {
  return item.variantTitle && item.variantTitle !== "Default Title"
    ? `${item.title} · ${item.variantTitle}`
    : item.title;
}

export function filterAndSortItems(
  items: DbacItem[],
  query: string,
  sort: ItemSort,
  descending: boolean,
): DbacItem[] {
  const needle = query.trim().toLowerCase();
  const value = (item: DbacItem): number | null =>
    sort === "change"
      ? percentChange(item.netSales, item.comparisonNetSales)
      : sort === "quantity"
        ? item.quantity
        : item.netSales;
  return items
    .filter(
      (item) =>
        !needle ||
        `${item.title} ${item.variantTitle ?? ""} ${item.sku ?? ""}`
          .toLowerCase()
          .includes(needle),
    )
    .sort((a, b) => {
      let result = 0;
      if (sort === "title") result = itemLabel(a).localeCompare(itemLabel(b));
      else {
        const av = value(a),
          bv = value(b);
        if (av == null)
          return bv == null ? itemLabel(a).localeCompare(itemLabel(b)) : 1;
        if (bv == null) return -1;
        result = av - bv;
      }
      return result === 0
        ? itemLabel(a).localeCompare(itemLabel(b))
        : descending
          ? -result
          : result;
    });
}

export function salesQuery(filters: DbacFilters): URLSearchParams {
  const params = new URLSearchParams({
    start: filters.start,
    end: filters.end,
    comparison: filters.comparison,
    source: filters.source,
    payments: [...filters.payments].sort().join(","),
  });
  if (filters.businessChannel && filters.businessChannel !== "all")
    params.set("businessChannel", filters.businessChannel);
  if (filters.dateBasis) params.set("dateBasis", filters.dateBasis);
  if (filters.fiscalPeriod) params.set("fiscalPeriod", filters.fiscalPeriod);
  if (filters.fiscalHorizon) params.set("fiscalHorizon", filters.fiscalHorizon);
  if (filters.workbookHistory) params.set("workbookHistory", "true");
  if (filters.invoiceValues) params.set("invoiceValues", "true");
  return params;
}
