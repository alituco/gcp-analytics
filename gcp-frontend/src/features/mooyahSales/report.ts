import { apiGet } from "@/src/lib/api/client";

export type SalesGrain = "daily" | "weekly" | "hourly";
type StoreDay = { storeId: number; date: string };
type Amounts = { netCents: number; checks: number };
type DailyAmounts = Amounts & { grossCents: number; taxCents: number };
export type HourlyPeriod = "DAY" | "WTD" | "4W";
export type SalesReport = {
  history: {
    start: string;
    end: string;
    expected: number;
    reported: number;
    netCents: number | null;
    checks: number | null;
    priorNetCents: number | null;
  }[];
  date: string;
  start: string;
  end: string;
  stores: { id: number; storeKey: string; name: string }[];
  expected: StoreDay[];
  days: (StoreDay & DailyAmounts)[];
  hourly: (StoreDay & Amounts & { hour: number })[];
  comparison: {
    start: string;
    end: string;
    expected: StoreDay[];
    days: (StoreDay & DailyAmounts)[];
  } | null;
};

export function fetchSalesReport(
  grain: SalesGrain,
  date: string,
  storeId: string,
  signal: AbortSignal,
  period: HourlyPeriod = "DAY",
  weekday = "",
) {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (storeId) params.set("storeId", storeId);
  if (grain === "hourly" && period !== "DAY") {
    params.set("period", period);
    if (weekday) params.set("weekday", weekday);
  }
  const query = params.toString();
  return apiGet<SalesReport>(
    `/api/mooyah/sales/${grain}${query ? "?" + query : ""}`,
    { signal },
  );
}

export function sumSales(rows: Amounts[]) {
  return rows.reduce(
    (totals, row) => ({
      netCents: totals.netCents + row.netCents,
      checks: totals.checks + row.checks,
    }),
    { netCents: 0, checks: 0 },
  );
}

function comparableSales(report: SalesReport, expected: StoreDay[]) {
  if (!expected.length || !report.comparison) return null;
  const key = (row: StoreDay) => row.storeId + "/" + row.date;
  const current = new Map(report.days.map((row) => [key(row), row]));
  const prior = new Map(report.comparison.days.map((row) => [key(row), row]));
  const eligible = new Set(report.comparison.expected.map(key));
  let priorCents = 0;
  let priorGrossCents = 0;
  let priorChecks = 0;
  let currentCents = 0;
  for (const cell of expected) {
    const date = new Date(cell.date + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - 364);
    const priorKey = key({
      storeId: cell.storeId,
      date: date.toISOString().slice(0, 10),
    });
    const previous = prior.get(priorKey);
    const present = current.get(key(cell));
    if (!eligible.has(priorKey) || !previous || !present) return null;
    priorCents += previous.netCents;
    priorGrossCents += previous.grossCents;
    priorChecks += previous.checks;
    currentCents += present.netCents;
  }
  const deltaCents = currentCents - priorCents;
  return {
    priorCents,
    priorGrossCents,
    priorChecks,
    deltaCents,
    percent: priorCents ? (100 * deltaCents) / Math.abs(priorCents) : undefined,
  };
}

function nativeIntervals(report: SalesReport, average: boolean) {
  const dates = [...new Set(report.expected.map((row) => row.date))];
  const hours = [...new Set(report.hourly.map((row) => row.hour))].sort(
    (a, b) => a - b,
  );
  return hours.map((hour) => {
    const rows = report.hourly.filter((row) => row.hour === hour);
    const label =
      hour < 24
        ? (hour % 12 || 12) + (hour < 12 ? " AM" : " PM")
        : "Plum interval " + hour;
    if (!average)
      return {
        label,
        present: true,
        ...sumSales(rows),
        coverage: `${rows.length} of ${report.expected.length} store-days`,
      };
    // A store reporting one interval does not establish zero sales in a different interval.
    const reported = new Set(rows.map((row) => row.storeId + "/" + row.date));
    const complete = new Set(
      dates.filter((date) =>
        report.expected
          .filter((row) => row.date === date)
          .every((row) => reported.has(row.storeId + "/" + date)),
      ),
    );
    const totals = sumSales(rows.filter((row) => complete.has(row.date)));
    return {
      label,
      present: complete.size > 0,
      netCents: complete.size ? totals.netCents / complete.size : 0,
      checks: complete.size ? totals.checks / complete.size : 0,
      coverage: `${complete.size} of ${dates.length} days`,
    };
  });
}

export function reportFigures(
  report: SalesReport,
  grain: SalesGrain,
  average = false,
) {
  const hourly = grain === "hourly";
  const facts = hourly ? report.hourly : report.days;
  const reported = new Set(facts.map((row) => row.storeId + "/" + row.date));
  const countReported = (rows: StoreDay[]) =>
    rows.filter((row) => reported.has(row.storeId + "/" + row.date)).length;
  const totals = sumSales(facts);
  const stores = report.stores.flatMap((store) => {
    const expected = report.expected.filter((row) => row.storeId === store.id);
    if (!expected.length) return [];
    return [
      {
        store,
        expected: expected.length,
        reported: countReported(expected),
        comparison: comparableSales(report, expected),
        ...sumSales(facts.filter((row) => row.storeId === store.id)),
      },
    ];
  });
  const dates = [...new Set(report.expected.map((row) => row.date))].sort();
  const series = hourly
    ? nativeIntervals(report, average)
    : dates.map((date) => {
        const rows = report.days.filter((row) => row.date === date);
        return {
          label: date,
          present: rows.length > 0,
          ...sumSales(rows),
          coverage: undefined,
        };
      });
  return {
    stores,
    comparison: comparableSales(report, report.expected),
    series,
    totals,
    reported: countReported(report.expected),
    expected: report.expected.length,
  };
}
