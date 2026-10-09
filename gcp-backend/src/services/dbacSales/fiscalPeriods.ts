import type { DbacFilters } from "./types";

export type FiscalPeriod = {
  key: string;
  year: number;
  number: number;
  start: string;
  end: string;
};
export type PeriodRange = { start: string; end: string };
const DAY = 86_400_000;

export function selectedFiscalPeriod(
  filters: DbacFilters,
  periods: FiscalPeriod[],
) {
  const period = periods.find((row) => row.key === filters.fiscalPeriod);
  if (
    !period ||
    filters.start !== period.start ||
    filters.end < period.start ||
    filters.end > period.end
  )
    throw Object.assign(
      new Error(
        "Choose dates within the selected fiscal period, starting on its first day.",
      ),
      { status: 400 },
    );
  return period;
}

export function fiscalComparison(
  filters: DbacFilters,
  kind: "prior" | "yoy",
  periods: FiscalPeriod[],
): PeriodRange | null {
  const current = selectedFiscalPeriod(filters, periods);
  const previousDay = new Date(Date.parse(current.start) - DAY)
    .toISOString()
    .slice(0, 10);
  const target = periods.find((row) =>
    kind === "yoy"
      ? row.year === current.year - 1 && row.number === current.number
      : row.end === previousDay,
  );
  // Missing calendar evidence is unavailable, never a calendar-date substitute.
  if (!target) return null;
  if (filters.end === current.end)
    return { start: target.start, end: target.end };
  const elapsed = Date.parse(filters.end) - Date.parse(current.start);
  const alignedEnd = new Date(Date.parse(target.start) + elapsed)
    .toISOString()
    .slice(0, 10);
  return {
    start: target.start,
    end: alignedEnd < target.end ? alignedEnd : target.end,
  };
}
