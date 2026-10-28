import type { DbacFilters, DbacFiscalHorizon } from "./types";

export type FiscalPeriod = {
  key: string;
  year: number;
  number: number;
  start: string;
  end: string;
};
export type PeriodRange = { start: string; end: string };
const DAY = 86_400_000;

function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

function validPeriod(period: FiscalPeriod): boolean {
  return (
    Number.isInteger(period.year) &&
    Number.isInteger(period.number) &&
    period.number >= 1 &&
    period.number <= 12 &&
    period.key === `${period.year}-P${period.number}` &&
    validDate(period.start) &&
    validDate(period.end) &&
    period.start <= period.end
  );
}

function horizonBounds(number: number, horizon: DbacFiscalHorizon) {
  if (horizon === "year") return { first: 1, count: 12 };
  if (horizon === "quarter")
    return { first: Math.floor((number - 1) / 3) * 3 + 1, count: 3 };
  return { first: number, count: 1 };
}

// A horizon is calendar evidence, not a guessed number of weeks. Require every
// constituent period and adjacent dates, even when the requested range is PTD.
function calendarRange(
  periods: FiscalPeriod[],
  year: number,
  first: number,
  count: number,
): PeriodRange | null {
  let start = "";
  let end = "";
  for (let number = first; number < first + count; number++) {
    const matches = periods.filter(
      (row) => row.year === year && row.number === number,
    );
    if (matches.length !== 1 || !validPeriod(matches[0])) return null;
    const row = matches[0];
    if (end && Date.parse(end) + DAY !== Date.parse(row.start)) return null;
    start ||= row.start;
    end = row.end;
  }
  return { start, end };
}

export function selectedFiscalPeriod(
  filters: DbacFilters,
  periods: FiscalPeriod[],
) {
  const matches = periods.filter((row) => row.key === filters.fiscalPeriod);
  const period = matches[0];
  const horizon = filters.fiscalHorizon ?? "period";
  if (!period)
    throw Object.assign(new Error("Choose a valid selected fiscal period."), {
      status: 400,
    });
  const bounds = horizonBounds(period.number, horizon);
  const range =
    matches.length === 1 && validPeriod(period)
      ? calendarRange(periods, period.year, bounds.first, bounds.count)
      : null;
  if (!range)
    throw Object.assign(
      new Error(
        `The selected fiscal ${horizon} calendar is incomplete or has conflicting dates.`,
      ),
      { status: 503 },
    );
  if (
    !validDate(filters.start) ||
    !validDate(filters.end) ||
    filters.start !== range.start ||
    filters.end < range.start ||
    filters.end > range.end
  )
    throw Object.assign(
      new Error(
        `Choose dates within the selected fiscal ${horizon}, starting on its first day.`,
      ),
      { status: 400 },
    );
  return { ...period, ...range };
}

export function fiscalComparison(
  filters: DbacFilters,
  kind: "prior" | "yoy",
  periods: FiscalPeriod[],
): PeriodRange | null {
  const current = selectedFiscalPeriod(filters, periods);
  const horizon = filters.fiscalHorizon ?? "period";
  const { first, count } = horizonBounds(current.number, horizon);
  const previousDay = new Date(Date.parse(current.start) - DAY)
    .toISOString()
    .slice(0, 10);
  let target: PeriodRange | null;
  if (kind === "prior" && horizon === "period") {
    const previous = periods.filter((row) => row.end === previousDay);
    target =
      previous.length === 1 && validPeriod(previous[0])
        ? calendarRange(periods, previous[0].year, previous[0].number, 1)
        : null;
  } else {
    const targetFirst = kind === "prior" ? first - count : first;
    const targetYear =
      kind === "yoy" || targetFirst < 1 ? current.year - 1 : current.year;
    target = calendarRange(
      periods,
      targetYear,
      targetFirst < 1 ? targetFirst + 12 : targetFirst,
      count,
    );
    if (kind === "prior" && target?.end !== previousDay) target = null;
  }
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
