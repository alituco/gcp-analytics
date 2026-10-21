import { TIMEZONE, addDays } from "./filters";
import type { DbacFilters } from "./types";

export class ReportingCutoffError extends Error {
  readonly status = 400;
}
// The reporting day follows the dashboard's Phoenix business day. Transaction
// and financial event dates continue to use the separate Chicago TIMEZONE.
export const REPORTING_CUTOFF_TIMEZONE = "America/Phoenix";
function todayInTimezone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function centralToday(now = new Date()): string {
  return todayInTimezone(now, TIMEZONE);
}
export function reportingToday(now = new Date()): string {
  return todayInTimezone(now, REPORTING_CUTOFF_TIMEZONE);
}
export function reportingThrough(now = new Date()): string {
  return addDays(reportingToday(now), -1);
}
/** Reporting uses completed Phoenix days; explicit capture management uses uncapped evidence. */
export function capReportingFilters(
  filters: DbacFilters,
  now = new Date(),
): DbacFilters {
  const through = reportingThrough(now);
  if (filters.start > through)
    throw new ReportingCutoffError(
      `Sales are available through ${through}. Choose a range with a completed business day.`,
    );
  return filters.end > through ? { ...filters, end: through } : filters;
}
