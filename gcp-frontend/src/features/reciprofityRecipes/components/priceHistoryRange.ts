export type PriceHistoryRange = "1M" | "3M" | "6M" | "1Y" | "3Y" | "ALL";

export const PRICE_HISTORY_RANGES: Array<{
  key: PriceHistoryRange;
  label: string;
  months: number | null;
}> = [
  { key: "1M", label: "1M", months: 1 },
  { key: "3M", label: "3M", months: 3 },
  { key: "6M", label: "6M", months: 6 },
  { key: "1Y", label: "1Y", months: 12 },
  { key: "3Y", label: "3Y", months: 36 },
  { key: "ALL", label: "All", months: null },
];

export function historyDateTimestamp(date: string): number {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return Date.UTC(year, month - 1, day, 12);
}

function subtractCalendarMonths(timestamp: number, months: number): number {
  const anchor = new Date(timestamp);
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() - months;
  const day = anchor.getUTCDate();
  const lastDayOfTargetMonth = new Date(
    Date.UTC(year, month + 1, 0, 12),
  ).getUTCDate();

  return Date.UTC(year, month, Math.min(day, lastDayOfTargetMonth), 12);
}

export function filterPriceHistoryByRange<T extends { date: string | null }>(
  points: T[],
  range: PriceHistoryRange,
): T[] {
  const dated = points.filter((point): point is T & { date: string } =>
    Boolean(point.date),
  );
  const rangeOption = PRICE_HISTORY_RANGES.find(
    (option) => option.key === range,
  );

  if (!rangeOption?.months || dated.length === 0) return dated;

  const latestTimestamp = Math.max(
    ...dated.map((point) => historyDateTimestamp(point.date)),
  );
  const startTimestamp = subtractCalendarMonths(
    latestTimestamp,
    rangeOption.months,
  );

  return dated.filter((point) => {
    const timestamp = historyDateTimestamp(point.date);
    return timestamp >= startTimestamp && timestamp <= latestTimestamp;
  });
}
