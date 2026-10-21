import { shiftDays } from "./utils";

export const REPORTING_TIMEZONE = "America/Phoenix";

export type FiscalPeriod = {
  key: string;
  year: number;
  number: number;
  start: string;
  end: string;
};
export type FiscalCalendar = {
  periods: FiscalPeriod[];
  today: string;
  reportingThrough?: string;
  reportingTimezone?: string;
};
export type FiscalHorizon = "period" | "quarter" | "year";

export function reportingThrough(
  calendar: Pick<FiscalCalendar, "today" | "reportingThrough">,
) {
  return calendar.reportingThrough ?? shiftDays(calendar.today, -1);
}

export function fiscalRange(period: FiscalPeriod, through: string) {
  if (period.start > through) return null;
  return {
    start: period.start,
    end: through < period.end ? through : period.end,
    fiscalPeriod: period.key,
  };
}

export function fiscalHorizonPeriods(
  period: FiscalPeriod,
  periods: FiscalPeriod[],
  horizon: FiscalHorizon,
): FiscalPeriod[] | null {
  const first =
    horizon === "year"
      ? 1
      : horizon === "quarter"
        ? Math.floor((period.number - 1) / 3) * 3 + 1
        : period.number;
  const count = horizon === "year" ? 12 : horizon === "quarter" ? 3 : 1;
  const selected = periods
    .filter(
      (p) =>
        p.year === period.year && p.number >= first && p.number < first + count,
    )
    .sort((a, b) => a.number - b.number);
  if (
    selected.length !== count ||
    selected.some(
      (p, index) =>
        p.number !== first + index ||
        p.start > p.end ||
        (index > 0 &&
          Date.parse(p.start) - Date.parse(selected[index - 1].end) !==
            86_400_000),
    )
  )
    return null;
  return selected;
}

export function fiscalReportingRange(
  period: FiscalPeriod,
  calendar: FiscalCalendar,
  horizon: FiscalHorizon,
) {
  const periods = fiscalHorizonPeriods(period, calendar.periods, horizon);
  if (!periods) return null;
  const range = fiscalRange(
    {
      ...period,
      start: periods[0].start,
      end: periods[periods.length - 1].end,
    },
    reportingThrough(calendar),
  );
  if (!range) return null;
  return {
    ...range,
    ...(horizon !== "period" ? { fiscalHorizon: horizon } : {}),
  };
}

export function fiscalScopeLabel(
  period: FiscalPeriod,
  periods: FiscalPeriod[],
  range: { start: string; end: string },
  horizon: FiscalHorizon,
) {
  const toDate = range.end < periods[periods.length - 1].end;
  const prefix = `FY${period.year} · `;
  if (horizon === "period")
    return `${prefix}P${period.number}${toDate ? " to date" : ""}`;
  if (horizon === "quarter")
    return `${prefix}Q${Math.ceil(period.number / 3)}${toDate ? " to date" : ""} (P${periods[0].number}–P${periods[periods.length - 1].number})`;
  const last =
    periods.find((p) => p.end >= range.end) ?? periods[periods.length - 1];
  return `${prefix}${toDate ? "Year to date" : "Full year"} (P1–P${last.number})`;
}

export function matchingFiscalPeriod(
  periods: FiscalPeriod[],
  range: { start: string; end: string },
) {
  return periods.find(
    (period) => period.start === range.start && period.end === range.end,
  );
}
