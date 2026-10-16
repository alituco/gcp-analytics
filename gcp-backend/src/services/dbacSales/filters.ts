import type {
  DbacBusinessChannel,
  DbacFilters,
  DbacFiscalHorizon,
  DbacPayment,
} from "./types";
import {
  fiscalComparison,
  type FiscalPeriod,
  type PeriodRange,
} from "./fiscalPeriods";

export const PAYMENTS: DbacPayment[] = [
  "paid",
  "pending",
  "authorized",
  "partially_paid",
  "partially_refunded",
  "refunded",
  "voided",
  "unknown",
];
export const SHOP_DOMAIN = "dunn-brothers-coffee.myshopify.com";
export const BRAND = "dunn_brothers" as const;
export const TIMEZONE = "America/Chicago";
// Earlier orders were selectively captured for fulfillment history, not a sales backfill.
export const REPORTING_HISTORY_START = "2024-01-01";
export const DAY = 86_400_000;
export const BUSINESS_CHANNELS: DbacBusinessChannel[] = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
  "unclassified",
];

export function validDate(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new Error("Choose valid start and end dates (YYYY-MM-DD).");
  return value;
}
export function addDays(value: string, days: number): string {
  return new Date(Date.parse(value) + days * DAY).toISOString().slice(0, 10);
}
export function dates(start: string, end: string): string[] {
  const count = (Date.parse(end) - Date.parse(start)) / DAY + 1;
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}
export function lastYear(date: string): string {
  const d = new Date(date);
  const year = d.getUTCFullYear() - 1;
  const month = d.getUTCMonth();
  const day = Math.min(
    d.getUTCDate(),
    new Date(Date.UTC(year, month + 1, 0)).getUTCDate(),
  );
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}
export function comparisonPeriod(
  filters: DbacFilters,
  kind = filters.comparison,
  fiscalPeriods: FiscalPeriod[] = [],
): PeriodRange | null {
  if (filters.fiscalPeriod)
    return fiscalComparison(filters, kind, fiscalPeriods);
  if (kind === "yoy")
    return { start: lastYear(filters.start), end: lastYear(filters.end) };
  const length =
    (Date.parse(filters.end) - Date.parse(filters.start)) / DAY + 1;
  return {
    start: addDays(filters.start, -length),
    end: addDays(filters.start, -1),
  };
}
export function parseFilters(query: Record<string, unknown>): DbacFilters {
  if (
    query.workbookHistory !== undefined &&
    query.workbookHistory !== "true" &&
    query.workbookHistory !== "false"
  )
    throw new Error("Workbook history must be true or false.");
  if (
    query.invoiceValues !== undefined &&
    query.invoiceValues !== "true" &&
    query.invoiceValues !== "false"
  )
    throw new Error("Invoice values must be true or false.");
  if (
    query.fiscalPeriod !== undefined &&
    (typeof query.fiscalPeriod !== "string" ||
      !/^\d{4}-P(?:[1-9]|1[0-2])$/.test(query.fiscalPeriod))
  )
    throw new Error("Choose a valid fiscal period.");
  if (
    query.fiscalHorizon !== undefined &&
    query.fiscalHorizon !== "period" &&
    query.fiscalHorizon !== "quarter" &&
    query.fiscalHorizon !== "year"
  )
    throw new Error("Choose a valid fiscal horizon: period, quarter or year.");
  if (query.fiscalHorizon !== undefined && query.fiscalPeriod === undefined)
    throw new Error("Choose a fiscal period for the fiscal horizon.");
  if (
    query.dateBasis !== undefined &&
    query.dateBasis !== "invoice" &&
    query.dateBasis !== "sales"
  )
    throw new Error("Choose invoice or sales dates.");
  const start = validDate(query.start),
    end = validDate(query.end);
  if (start > end || Date.parse(end) - Date.parse(start) > 3660 * DAY)
    throw new Error("Choose a range of no more than ten years.");
  const comparison = query.comparison ?? "yoy";
  if (comparison !== "prior" && comparison !== "yoy")
    throw new Error("Comparison must be prior or yoy.");
  const source = query.source ?? "all";
  if (
    source !== "all" &&
    source !== "shop" &&
    source !== "subscriptions" &&
    source !== "draft_orders"
  )
    throw new Error("Choose a valid order source.");
  if (query.payments !== undefined && typeof query.payments !== "string")
    throw new Error("Choose valid payment statuses.");
  const payments =
    query.payments === undefined
      ? [...PAYMENTS]
      : String(query.payments).split(",").filter(Boolean);
  if (payments.some((payment) => !PAYMENTS.includes(payment as DbacPayment)))
    throw new Error("Choose valid payment statuses.");
  if (
    query.businessChannel !== undefined &&
    query.businessChannel !== "all" &&
    !BUSINESS_CHANNELS.includes(query.businessChannel as DbacBusinessChannel)
  )
    throw new Error("Choose a valid business category.");
  return {
    start,
    end,
    ...(query.workbookHistory === "true" ? { workbookHistory: true } : {}),
    ...(query.invoiceValues === "true" ? { invoiceValues: true } : {}),
    ...(query.fiscalPeriod !== undefined
      ? { fiscalPeriod: query.fiscalPeriod as string }
      : {}),
    ...(query.fiscalHorizon !== undefined
      ? { fiscalHorizon: query.fiscalHorizon as DbacFiscalHorizon }
      : {}),
    ...(query.dateBasis !== undefined
      ? { dateBasis: query.dateBasis as "invoice" | "sales" }
      : {}),
    comparison,
    source,
    payments: [...new Set(payments)] as DbacPayment[],
    ...(query.businessChannel !== undefined
      ? {
          businessChannel: query.businessChannel as "all" | DbacBusinessChannel,
        }
      : {}),
  };
}
export function parsePagination(query: Record<string, unknown>) {
  const integer = (value: unknown, fallback: number, maximum: number) => {
    if (value === undefined) return fallback;
    if (
      typeof value !== "string" ||
      !/^[1-9]\d*$/.test(value) ||
      Number(value) > maximum
    )
      throw new Error("Choose valid pagination values.");
    return Number(value);
  };
  if (
    query.q !== undefined &&
    (typeof query.q !== "string" || query.q.length > 100)
  )
    throw new Error("Search must be at most 100 characters.");
  return {
    page: integer(query.page, 1, 100_000),
    pageSize: integer(query.pageSize, 25, 100),
    q: String(query.q ?? "").trim(),
  };
}
