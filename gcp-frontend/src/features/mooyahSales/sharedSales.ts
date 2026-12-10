import { apiGet } from "@/src/lib/api/client";
import type { Store } from "@/src/lib/api/stores";
import type {
  KPIMetric,
  StorePerformance,
  TimeHorizonData,
} from "../dailySales/types";
import type { DashboardResponse, HourlyPeriod } from "../hourlySales/api/types";
import type { WeeklyStore } from "../weeklySales/api/weeklySalesApi";
import type { SalesReport, SalesGrain } from "./report";

type Facts = SalesReport & {
  fiscal?: Partial<Record<"PTD" | "QTD" | "YTD", string>>;
};
type Row = Facts["days"][number];
export function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function loadFacts(
  grain: SalesGrain,
  lookback: number,
  date?: string,
  signal?: AbortSignal,
  storeId?: number,
) {
  const query = new URLSearchParams({ lookback: String(lookback) });
  if (date) query.set("date", date);
  if (storeId) query.set("storeId", String(storeId));
  return apiGet<Facts>(`/api/mooyah/sales/${grain}?${query}`, { signal });
}
export function directory(report: Facts): Store[] {
  return report.stores.map((s) => ({
    id: s.id,
    store_key: s.storeKey,
    display_name: s.name,
    brand_key: "mooyah",
    owner_franchisee_id: null,
    plum_franchisees: s.franchisees ?? [],
    is_active: true,
    comp: s.comp,
  }));
}
function total(rows: Row[]) {
  return rows.reduce(
    (a, r) => ({
      sales: a.sales + r.netCents,
      traffic: a.traffic + r.checks,
      gross: a.gross + r.grossCents,
      tax: a.tax + r.taxCents,
    }),
    { sales: 0, traffic: 0, gross: 0, tax: 0 },
  );
}
function span(report: Facts, from: string, to: string, keys?: number[]) {
  const ids = new Set(
    report.stores
      .filter((s) => !keys || keys.includes(Number(s.storeKey)))
      .map((s) => s.id),
  );
  const selected = (r: { storeId: number; date: string }) =>
    ids.has(r.storeId) && r.date >= from && r.date <= to;
  const rows = report.days.filter(selected);
  const compared = new Set(
    (report.comparison?.days ?? []).map((r) => r.storeId + "/" + r.date),
  );
  const complete =
    rows.length > 0 &&
    rows.length === report.expected.filter(selected).length &&
    rows.every((r) => compared.has(r.storeId + "/" + shift(r.date, -364)));
  const prior = complete
    ? total(
        (report.comparison?.days ?? []).filter(
          (r) =>
            ids.has(r.storeId) &&
            r.date >= shift(from, -364) &&
            r.date <= shift(to, -364),
        ),
      )
    : null;
  return { rows, ...total(rows), prior };
}
const change = (cur: number, prev: number | undefined) =>
  prev ? ((cur - prev) * 100) / Math.abs(prev) : null;
function first(date: string, range: string) {
  const days: Record<string, number> = {
    "1D": 1,
    "1W": 7,
    "1M": 30,
    "3M": 90,
    "1Y": 365,
  };
  return range === "YTD"
    ? date.slice(0, 4) + "-01-01"
    : shift(date, 1 - (days[range] ?? 1));
}
export function dailyWidgets(
  r: Facts,
  keys: number[] | undefined,
  kpiRange: string,
  trendRange: string,
  rankRange: string,
) {
  const asOf = r.date;
  const start = first(asOf, kpiRange);
  const k = span(r, start, asOf, keys);
  const reportingStores = new Set(k.rows.map((row) => row.storeId));
  const matchedStores = k.prior
    ? []
    : r.stores
        .filter((store) => reportingStores.has(store.id))
        .flatMap((store) => {
          const result = span(r, start, asOf, [Number(store.storeKey)]);
          return result.prior ? [result] : [];
        });
  const comparison = k.prior
    ? {
        currentSales: k.sales,
        currentTraffic: k.traffic,
        priorSales: k.prior.sales,
        priorTraffic: k.prior.traffic,
      }
    : matchedStores.length
      ? {
          currentSales: matchedStores.reduce(
            (sum, store) => sum + store.sales,
            0,
          ),
          currentTraffic: matchedStores.reduce(
            (sum, store) => sum + store.traffic,
            0,
          ),
          priorSales: matchedStores.reduce(
            (sum, store) => sum + store.prior!.sales,
            0,
          ),
          priorTraffic: matchedStores.reduce(
            (sum, store) => sum + store.prior!.traffic,
            0,
          ),
        }
      : null;
  const comparisonLabel = matchedStores.length
    ? `vs LY · ${matchedStores.length} matched ${matchedStores.length === 1 ? "store" : "stores"}`
    : undefined;
  const kpis: KPIMetric[] = [];
  const add = (
    label: string,
    value: number,
    previous: number | undefined,
    format: KPIMetric["format"],
    comparableValue = value,
    labelForComparison?: string,
  ) =>
    kpis.push({
      label,
      value,
      previousValue: previous ?? 0,
      format,
      changePercent: change(comparableValue, previous),
      comparisonLabel: labelForComparison,
      hideComparison: previous === undefined,
      supportingText:
        previous === undefined ? "Last year unavailable" : undefined,
    });
  if (k.rows.length) {
    add(
      "Total System Sales",
      k.sales / 100,
      comparison ? comparison.priorSales / 100 : undefined,
      "currency",
      comparison ? comparison.currentSales / 100 : undefined,
      comparisonLabel,
    );
    add(
      "Total Checks",
      k.traffic,
      comparison?.priorTraffic,
      "number",
      comparison?.currentTraffic,
      comparisonLabel,
    );
    add(
      "Average Check",
      k.traffic ? k.sales / 100 / k.traffic : 0,
      comparison?.priorTraffic
        ? comparison.priorSales / 100 / comparison.priorTraffic
        : undefined,
      "currency",
      comparison?.currentTraffic
        ? comparison.currentSales / 100 / comparison.currentTraffic
        : 0,
      comparisonLabel,
    );
    const compKeys = r.stores
      .filter((s) => s.comp && (!keys || keys.includes(Number(s.storeKey))))
      .map((s) => Number(s.storeKey));
    const c = span(r, first(asOf, kpiRange), asOf, compKeys);
    if (c.rows.length)
      add(
        "Comp Sales",
        c.sales / 100,
        c.prior ? c.prior.sales / 100 : undefined,
        "currency",
      );
  }
  const byDate = new Map<
    string,
    { date: string; sales: number; traffic: number }
  >();
  for (const row of span(r, first(asOf, trendRange), asOf, keys).rows) {
    const day = byDate.get(row.date) ?? {
      date: row.date,
      sales: 0,
      traffic: 0,
    };
    day.sales += row.netCents / 100;
    day.traffic += row.checks;
    byDate.set(row.date, day);
  }
  const ranked: StorePerformance[] = r.stores
    .filter((s) => !keys || keys.includes(Number(s.storeKey)))
    .flatMap((s) => {
      const v = span(r, first(asOf, rankRange), asOf, [Number(s.storeKey)]);
      return v.rows.length
        ? [
            {
              storeId: s.storeKey,
              storeName: s.name,
              location: "",
              sales: v.sales / 100,
              compSalesPercent: change(v.sales, v.prior?.sales),
              customerServiceRating: null,
              rankChange: 0,
            },
          ]
        : [];
    })
    .sort((a, b) => b.sales - a.sales);
  const horizons: TimeHorizonData[] = [];
  for (const horizon of ["PTD", "QTD", "YTD"] as const) {
    const start = r.fiscal?.[horizon];
    if (!start) continue;
    const v = span(r, start, asOf, keys);
    if (v.rows.length)
      horizons.push({
        horizon,
        sales: v.sales / 100,
        trafficCount: v.traffic,
        varianceToLY: change(v.sales, v.prior?.sales),
      });
  }
  return {
    kpis,
    trend: [...byDate.values()],
    horizons,
    top: ranked.slice(0, 5),
    bottom: ranked.slice(-5).reverse(),
  };
}
function weeksData(r: Facts, weeks: number, keys?: number[]) {
  return Array.from({ length: weeks }, (_, i) => {
    const end = shift(r.date, -7 * (weeks - i - 1)),
      week = shift(end, -6),
      v = span(r, week, end, keys);
    return v.rows.length
      ? [
          {
            week,
            weekLabel: new Date(week + "T12:00:00Z").toLocaleDateString(
              "en-US",
              { month: "short", day: "numeric", timeZone: "UTC" },
            ),
            sales: v.sales / 100,
            grossSales: v.gross / 100,
            tax: v.tax / 100,
            traffic: v.traffic,
            salesGrowthPercent: change(v.sales, v.prior?.sales) ?? NaN,
          },
        ]
      : [];
  }).flat();
}
export async function weeklyData(
  weeks: number,
  asOf?: string,
  keys?: number[],
  signal?: AbortSignal,
) {
  const r = await loadFacts("weekly", 7 * weeks, asOf, signal);
  const weekStart = shift(r.date, -6);
  const stores: WeeklyStore[] = r.stores
    .filter((s) => !keys || keys.includes(Number(s.storeKey)))
    .map((s) => {
      const ids = [Number(s.storeKey)],
        v = span(r, weekStart, r.date, ids),
        last = span(r, r.date, r.date, ids);
      return {
        storeId: s.storeKey,
        storeName: s.name,
        type: s.corporate ? "corporate" : "franchise",
        plumFranchisees: s.franchisees?.map((group) => group.name) ?? [],
        region: "",
        salesBand: "",
        geography: "",
        city: "",
        state: "",
        latitude: 0,
        longitude: 0,
        isComp: !!s.comp,
        tags: [],
        weeklySales: v.sales / 100,
        weeklyTraffic: v.traffic,
        yesterdaySales: last.rows.length ? last.sales / 100 : undefined,
        yesterdayTraffic: last.rows.length ? last.traffic : undefined,
        lastYearWeeklySales: v.prior ? v.prior.sales / 100 : undefined,
        salesChangePercent: change(v.sales, v.prior?.sales) ?? NaN,
        trafficChangePercent: change(v.traffic, v.prior?.traffic) ?? NaN,
        weeklyHistory: weeksData(r, weeks, ids),
        reported: v.rows.length > 0,
      };
    });
  return {
    brand: "mooyah",
    asOf: r.date,
    weekStart,
    weekEnd: r.date,
    weeks,
    stores,
    weeklyData: weeksData(r, weeks, keys),
  };
}
export async function hourlyDashboard(
  store: string,
  period: HourlyPeriod,
  asOf: string,
  weekday: string,
): Promise<DashboardResponse> {
  const roster = await loadFacts("hourly", 1, asOf);
  const id = roster.stores.find((s) => s.storeKey === store)?.id;
  if (store !== "ALL" && !id) throw Error("Store unavailable");
  const weekDay = new Date(asOf + "T12:00:00Z").getUTCDay();
  const start =
    period === "DAY"
      ? asOf
      : period === "WTD"
        ? shift(asOf, -((weekDay + 6) % 7))
        : roster.fiscal?.[period];
  if (!start)
    throw Error("No MOOYAH fiscal calendar is available for this period.");
  const length =
    Math.round((Date.parse(asOf) - Date.parse(start)) / 86400000) + 1;
  const get = async (date: string) => {
    const r =
      date === asOf && length === 1 && !id
        ? roster
        : await loadFacts("hourly", length, date, undefined, id);
    const hours = new Map<
      number,
      { hour: number; net_sales: number; orders_count: number }
    >();
    const dates = new Set<string>();
    for (const row of r.hourly) {
      if (
        weekday !== "ALL" &&
        new Date(row.date + "T12:00:00Z").getUTCDay() !== Number(weekday)
      )
        continue;
      dates.add(row.date);
      const h = hours.get(row.hour) ?? {
        hour: row.hour,
        net_sales: 0,
        orders_count: 0,
      };
      h.net_sales += row.netCents / 100;
      h.orders_count += row.checks;
      hours.set(h.hour, h);
    }
    return { hourly: [...hours.values()], days: dates.size };
  };
  const [current, last_year] = await Promise.all([
    get(asOf),
    get(shift(asOf, -364)),
  ]);
  return {
    brand: "mooyah",
    store,
    range: {
      period,
      start,
      end: asOf,
      days: current.days,
      lastYearDays: last_year.days,
    },
    current,
    last_year,
  };
}
