export type FiscalPeriod = {
  key: string;
  year: number;
  number: number;
  start: string;
  end: string;
};
export type FiscalCalendar = { periods: FiscalPeriod[]; today: string };

export function fiscalRange(period: FiscalPeriod, today: string) {
  return {
    start: period.start,
    end: period.end < today ? period.end : today,
    fiscalPeriod: period.key,
  };
}

export function matchingFiscalPeriod(
  periods: FiscalPeriod[],
  range: { start: string; end: string },
) {
  return periods.find(
    (period) => period.start === range.start && period.end === range.end,
  );
}
