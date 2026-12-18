import { apiGet } from "@/src/lib/api/client";
import type { Store } from "@/src/lib/api/stores";
import type {
  KPIMetric,
  StorePerformance,
  TimeHorizonData,
} from "../dailySales/types";
import {
  getHierarchyLeafColor,
  MOOYAH_REV_CENTER_HIERARCHY,
} from "../dailySales/data/revCenterHierarchy";
import type { DashboardResponse, HourlyPeriod } from "../hourlySales/api/types";
import type { WeeklyStore } from "../weeklySales/api/weeklySalesApi";
import type { SalesReport, SalesGrain } from "./report";

type Facts = SalesReport & {
  revenue_centers?: {
    storeId: number;
    date: string;
    centers: { name: string; netCents: number; checks: number }[];
  }[];
  daypartProfile?: { daypart: string; window: string }[];
  dayparts?: {
    storeId: number;
    date: string;
    part: number | null;
    netCents: number;
    checks: number;
  }[];
  horizonComparisons?: {
    horizon: TimeHorizonData["horizon"];
    storeId: number;
    netCents: number;
    checks: number;
    matchedNetCents: number;
    priorNetCents: number;
    coverage: NonNullable<TimeHorizonData["coverage"]>;
  }[];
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
  includeRevenueCenters = false,
) {
  const query = new URLSearchParams({ lookback: String(lookback) });
  if (date) query.set("date", date);
  if (storeId) query.set("storeId", String(storeId));
  if (grain === "weekly" && includeRevenueCenters)
    query.set("includeRevenueCenters", "1");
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
      // A single PAR day makes the tax total for this interval unknown.
      tax:
        a.tax === null || r.taxCents === null
          ? null
          : a.tax + (r.taxCents ?? 0),
    }),
    { sales: 0, traffic: 0, gross: 0, tax: 0 as number | null },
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
export function mooyahDayparts(
  report: Facts,
  keys: number[] | undefined,
  range: string,
) {
  const start = first(report.date, range);
  const scope = report.stores.filter(
    (store) => !keys || keys.includes(Number(store.storeKey)),
  );
  const ids = new Set(scope.map((store) => store.id));
  const rows = (report.dayparts ?? []).filter((row) => ids.has(row.storeId));
  const index = (storeId: number, date: string) => storeId + "/" + date;
  const covered = new Set(rows.map((row) => index(row.storeId, row.date)));
  const expected = report.days.filter(
    (row) =>
      ids.has(row.storeId) && row.date >= start && row.date <= report.date,
  );
  const excludedStores = scope.flatMap((store) => {
    const salesDays = expected.filter((day) => day.storeId === store.id);
    const missing = salesDays.filter(
      (day) => !covered.has(index(store.id, day.date)),
    );
    if (!missing.length) return [];
    const dates = missing.map((day) => day.date).sort();
    return [
      {
        storeId: store.storeKey,
        storeName: store.name,
        salesDays: salesDays.length,
        coveredDays: salesDays.length - missing.length,
        missingCurrentDays: missing.length,
        firstMissingDate: dates[0],
        lastMissingDate: dates.at(-1)!,
        reason:
          missing.length === salesDays.length
            ? ("no_hourly_data" as const)
            : ("partial_hourly_data" as const),
      },
    ];
  });
  const excluded = new Set(excludedStores.map((store) => store.storeId));
  const eligible = new Set(
    scope
      .filter((store) => !excluded.has(store.storeKey))
      .map((store) => store.id),
  );
  const current = rows.filter(
    (row) =>
      eligible.has(row.storeId) && row.date >= start && row.date <= report.date,
  );
  const currentDates = new Set(
    current.map((row) => index(row.storeId, row.date)),
  );
  const prior = rows.filter((row) =>
    currentDates.has(index(row.storeId, shift(row.date, 364))),
  );
  const paired = current.every((row) =>
    covered.has(index(row.storeId, shift(row.date, -364))),
  );
  // Unassigned hours still establish hourly coverage for the store-day.
  const net = current.reduce(
    (sum, row) => sum + (row.part === null ? 0 : row.netCents),
    0,
  );
  const sum = (input: typeof rows, part: number) =>
    input
      .filter((row) => row.part === part)
      .reduce(
        (totals, row) => ({
          net: totals.net + row.netCents,
          checks: totals.checks + row.checks,
        }),
        { net: 0, checks: 0 },
      );
  const data = current.length
    ? (report.daypartProfile ?? []).map((definition, part) => {
        const now = sum(current, part),
          last = sum(prior, part);
        return {
          ...definition,
          sales: now.net / 100,
          traffic: now.checks,
          avgCheck: now.checks ? now.net / 100 / now.checks : 0,
          salesMixPercent: net ? (100 * now.net) / net : 0,
          lastYearSales: last.net / 100,
          salesChangePercent: paired ? change(now.net, last.net) : null,
        };
      })
    : [];
  return {
    data,
    coverage: { isComplete: excludedStores.length === 0, excludedStores },
  };
}

const EXCLUDED_REVENUE_CENTERS = new Set([
  "fundraiser",
  "fundraiser togo",
  "kiosk any",
]);

function aggregateRevenueCenters(
  report: Facts,
  keys: number[] | undefined,
  start: string,
) {
  const stores = report.stores.filter(
    (store) => !keys || keys.includes(Number(store.storeKey)),
  );
  const ids = new Set(stores.map((store) => store.id));
  const selected = (row: { storeId: number; date: string }) =>
    ids.has(row.storeId) && row.date >= start && row.date <= report.date;
  const rows = (report.revenue_centers ?? []).filter(selected);
  const values = new Map<
    string,
    { name: string; netCents: number; checks: number }
  >();
  for (const row of rows) {
    for (const center of row.centers) {
      if (
        EXCLUDED_REVENUE_CENTERS.has(
          center.name.trim().toLowerCase().replace(/\s+/g, " "),
        )
      )
        continue;
      const total = values.get(center.name) ?? {
        name: center.name,
        netCents: 0,
        checks: 0,
      };
      total.netCents += center.netCents;
      total.checks += center.checks;
      values.set(center.name, total);
    }
  }
  const reports = new Set(rows.map((row) => row.storeId + "/" + row.date));
  const missing = report.days.filter(
    (row) =>
      selected(row) &&
      (row.netCents !== 0 ||
        row.grossCents !== 0 ||
        (row.taxCents ?? 0) !== 0 ||
        row.checks !== 0) &&
      !reports.has(row.storeId + "/" + row.date),
  );
  return {
    centers: [...values.values()].sort((a, b) => b.netCents - a.netCents),
    missing: missing.length,
  };
}

function channelMix(
  centers: ReturnType<typeof aggregateRevenueCenters>["centers"],
) {
  const applicable = centers.filter((row) => row.netCents > 0);
  const total = applicable.reduce((sum, row) => sum + row.netCents, 0);
  return applicable.map((row) => ({
    channel: row.name,
    revCenterId: row.name,
    netSales: row.netCents / 100,
    checkCount: row.checks,
    pct: (100 * row.netCents) / total,
  }));
}

export function mooyahRevenueCenters(
  report: Facts,
  keys: number[] | undefined,
  range: string,
) {
  const mix = aggregateRevenueCenters(report, keys, first(report.date, "1M"));
  const detail = aggregateRevenueCenters(
    report,
    keys,
    first(report.date, range),
  );
  const hierarchy = MOOYAH_REV_CENTER_HIERARCHY;
  const channels = channelMix(mix.centers).map((row) => ({
    channel: row.channel,
    revCenterId: row.revCenterId,
    value: row.pct,
    color: getHierarchyLeafColor(hierarchy, row.revCenterId),
  }));
  return {
    channels,
    hierarchy,
    mixMissing: mix.missing,
    detailMissing: detail.missing,
    segments: detail.centers.map((row) => ({
      segment: row.name,
      revCenterId: row.name,
      sales: row.netCents / 100,
      traffic: row.checks,
      avgCheck: row.checks ? row.netCents / 100 / row.checks : 0,
      compSales: 0,
    })),
  };
}

export function mooyahWeeklyChannelMix(
  report: Facts,
  weeks: number,
  keys?: number[],
) {
  const start = shift(report.date, 1 - 7 * weeks);
  const mix = aggregateRevenueCenters(report, keys, start);
  return {
    brand: "mooyah",
    asOf: report.date,
    weeks,
    start,
    channels: channelMix(mix.centers),
    missingStoreDays: mix.missing,
  };
}

// Store selection is local to the MOOYAH dashboard. Combine cents, never
// store percentages, and keep the displayed period totals independent.
function timeHorizons(report: Facts, keys?: number[]) {
  const horizons: TimeHorizonData[] = [];
  const ids = new Set(
    report.stores
      .filter((store) => !keys || keys.includes(Number(store.storeKey)))
      .map((store) => store.id),
  );
  for (const horizon of ["PTD", "QTD", "YTD"] as const) {
    const start = report.fiscal?.[horizon];
    if (!start) continue;
    if (!report.horizonComparisons) {
      // Older responses have no per-store calendar or coverage information.
      const v = span(report, start, report.date, keys);
      if (v.rows.length)
        horizons.push({
          horizon,
          sales: v.sales / 100,
          trafficCount: v.traffic,
          varianceToLY: change(v.sales, v.prior?.sales),
        });
      continue;
    }
    const parts = report.horizonComparisons.filter(
      (part) => part.horizon === horizon && ids.has(part.storeId),
    );
    if (
      !parts.length ||
      (!parts.some((part) => part.coverage.matchedDays > 0) &&
        !report.days.some((day) => day.date >= start && ids.has(day.storeId)))
    )
      continue;
    let sales = 0,
      trafficCount = 0,
      matched = 0,
      prior = 0;
    const coverage: NonNullable<TimeHorizonData["coverage"]> = {
      matchedDays: 0,
      eligibleDays: 0,
      excludedDays: 0,
      storeCount: parts.length,
      comparisonStart:
        parts.length === 1 ? parts[0].coverage.comparisonStart : null,
    };
    for (const part of parts) {
      sales += part.netCents;
      trafficCount += part.checks;
      matched += part.matchedNetCents;
      prior += part.priorNetCents;
      coverage.matchedDays += part.coverage.matchedDays;
      coverage.eligibleDays += part.coverage.eligibleDays;
      coverage.excludedDays += part.coverage.excludedDays;
    }
    horizons.push({
      horizon,
      sales: sales / 100,
      trafficCount,
      varianceToLY: change(matched, prior),
      coverage,
    });
  }
  return horizons;
}

// The server classifies gaps using history outside the selected window.
// Sum its pairs for percentages, but keep every reported sale in the headline.
function dailyPeriod(report: Facts, stores: Facts["stores"], start: string) {
  const ids = new Set(stores.map((s) => s.id));
  const selected = (row: { storeId: number; date: string }) =>
    ids.has(row.storeId) && row.date >= start && row.date <= report.date;
  const rows = report.days.filter(selected);
  const matched = new Set<number>();
  let currentSales = 0,
    currentTraffic = 0,
    priorSales = 0,
    priorTraffic = 0;
  if (report.dailyComparisons) {
    for (const pair of report.dailyComparisons) {
      if (!selected(pair)) continue;
      matched.add(pair.storeId);
      currentSales += pair.netCents;
      currentTraffic += pair.checks;
      priorSales += pair.priorNetCents;
      priorTraffic += pair.priorChecks;
    }
  } else {
    // Older servers provided complete store periods only. An explicit empty
    // pairs list is authoritative and must never fall back to raw history.
    for (const store of stores) {
      const period = span(report, start, report.date, [Number(store.storeKey)]);
      if (!period.prior) continue;
      matched.add(store.id);
      currentSales += period.sales;
      currentTraffic += period.traffic;
      priorSales += period.prior.sales;
      priorTraffic += period.prior.traffic;
    }
  }
  return {
    ...total(rows),
    hasData: rows.length > 0 || matched.size > 0,
    comparison: matched.size
      ? {
          currentSales,
          currentTraffic,
          priorSales,
          priorTraffic,
          count: matched.size,
        }
      : null,
  };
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
  const stores = r.stores.filter(
    (store) => !keys || keys.includes(Number(store.storeKey)),
  );
  const k = dailyPeriod(r, stores, start);
  const comparison = k.comparison;
  const comparisonLabel =
    comparison && comparison.count < stores.length
      ? `vs LY · ${comparison.count} matched ${comparison.count === 1 ? "store" : "stores"}`
      : undefined;
  const kpis: KPIMetric[] = [];
  const add = (
    label: string,
    value: number,
    previous: number | undefined,
    format: KPIMetric["format"],
    comparableValue: number | null = value,
    labelForComparison?: string,
    unavailableLabel = "Last year unavailable",
  ) =>
    kpis.push({
      label,
      value,
      previousValue: previous ?? 0,
      format,
      changePercent:
        comparableValue === null ? null : change(comparableValue, previous),
      comparisonLabel: labelForComparison,
      hideComparison: previous === undefined,
      supportingText: previous === undefined ? unavailableLabel : undefined,
    });
  if (k.hasData) {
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
        : comparison
          ? 0
          : undefined,
      "currency",
      comparison?.currentTraffic
        ? comparison.currentSales / 100 / comparison.currentTraffic
        : null,
      comparisonLabel,
    );
    const compStores = stores.filter((s) => s.comp);
    const c = dailyPeriod(r, compStores, start);
    if (c.hasData) {
      const paired = c.comparison;
      const matched = `${paired?.count ?? 0}/${compStores.length} matched`;
      add(
        "Comp Sales",
        c.sales / 100,
        paired ? paired.priorSales / 100 : undefined,
        "currency",
        paired ? paired.currentSales / 100 : undefined,
        `vs LY · ${matched}`,
        matched,
      );
    }
  }
  const byDate = new Map<
    string,
    { date: string; sales: number; traffic: number }
  >();
  const trendStart = first(asOf, trendRange);
  const ids = new Set(stores.map((s) => s.id));
  for (const row of r.days) {
    if (!ids.has(row.storeId) || row.date < trendStart || row.date > asOf)
      continue;
    const day = byDate.get(row.date) ?? {
      date: row.date,
      sales: 0,
      traffic: 0,
    };
    day.sales += row.netCents / 100;
    day.traffic += row.checks;
    byDate.set(row.date, day);
  }
  const rankStart = first(asOf, rankRange);
  const ranked: StorePerformance[] = stores
    .flatMap((s) => {
      const v = dailyPeriod(r, [s], rankStart);
      return v.hasData
        ? [
            {
              storeId: s.storeKey,
              storeName: s.name,
              location: "",
              sales: v.sales / 100,
              compSalesPercent: v.comparison
                ? change(v.comparison.currentSales, v.comparison.priorSales)
                : null,
              customerServiceRating: null,
              rankChange: 0,
            },
          ]
        : [];
    })
    .sort((a, b) => b.sales - a.sales);
  return {
    kpis,
    trend: [...byDate.values()],
    horizons: timeHorizons(r, keys),
    top: ranked.slice(0, 5),
    bottom: ranked.slice(-5).reverse(),
  };
}
function weeklyStorePeriod(
  report: Facts,
  store: Facts["stores"][number],
  start: string,
  end: string,
) {
  const period = span(report, start, end, [Number(store.storeKey)]);
  const isComp = store.comp === true;
  return {
    ...period,
    isComp,
    compPrior: isComp && period.rows.length === 7 ? period.prior : null,
  };
}

function weeksData(r: Facts, weeks: number, keys?: number[]) {
  const stores = r.stores.filter(
    (store) => !keys || keys.includes(Number(store.storeKey)),
  );
  return Array.from({ length: weeks }, (_, i) => {
    const end = shift(r.date, -7 * (weeks - i - 1)),
      week = shift(end, -6),
      v = span(r, week, end, keys);
    if (!v.rows.length) return [];
    let currentCompSales = 0;
    let priorCompSales = 0;
    for (const store of stores) {
      const period = weeklyStorePeriod(r, store, week, end);
      if (period.compPrior) {
        currentCompSales += period.sales;
        priorCompSales += period.compPrior.sales;
      }
    }
    return [
      {
        week,
        weekLabel: new Date(week + "T12:00:00Z").toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }),
        sales: v.sales / 100,
        grossSales: v.gross / 100,
        tax: v.tax === null ? null : v.tax / 100,
        traffic: v.traffic,
        salesGrowthPercent: change(currentCompSales, priorCompSales) ?? NaN,
      },
    ];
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
        v = weeklyStorePeriod(r, s, weekStart, r.date),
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
        isComp: v.isComp,
        tags: [],
        weeklySales: v.sales / 100,
        weeklyTraffic: v.traffic,
        yesterdaySales: last.rows.length ? last.sales / 100 : undefined,
        yesterdayTraffic: last.rows.length ? last.traffic : undefined,
        lastYearWeeklySales: v.compPrior ? v.compPrior.sales / 100 : undefined,
        lastYearWeeklyTraffic: v.compPrior?.traffic,
        salesChangePercent: change(v.sales, v.compPrior?.sales) ?? NaN,
        trafficChangePercent: change(v.traffic, v.compPrior?.traffic) ?? NaN,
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

export async function mooyahWeeklyVisuals(
  weeks: number,
  asOf?: string,
  keys?: number[],
  signal?: AbortSignal,
) {
  const report = await loadFacts(
    "weekly",
    7 * weeks,
    asOf,
    signal,
    undefined,
    true,
  );
  return {
    summary: {
      brand: "mooyah",
      asOf: report.date,
      weeks,
      weeklyData: weeksData(report, weeks, keys),
    },
    channelMix: mooyahWeeklyChannelMix(report, weeks, keys),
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
    return r.hourly.filter(
      (row) =>
        weekday === "ALL" ||
        new Date(row.date + "T12:00:00Z").getUTCDay() === Number(weekday),
    );
  };
  const [currentRows, priorRows] = await Promise.all([
    get(asOf),
    get(shift(asOf, -364)),
  ]);
  const currentKeys = new Set(
    currentRows.map((row) => `${row.storeId}/${row.date}`),
  );
  const priorKeys = new Set(
    priorRows.map((row) => `${row.storeId}/${shift(row.date, 364)}`),
  );
  const matchedKeys = new Set(
    [...currentKeys].filter((key) => priorKeys.has(key)),
  );
  const matchedCurrent = currentRows.filter((row) =>
    matchedKeys.has(`${row.storeId}/${row.date}`),
  );
  const matchedPrior = priorRows.filter((row) =>
    matchedKeys.has(`${row.storeId}/${shift(row.date, 364)}`),
  );

  function aggregateHours(rows: Facts["hourly"]) {
    const hours = new Map<
      number,
      { hour: number; net_sales: number; orders_count: number }
    >();
    const dates = new Set<string>();
    for (const row of rows) {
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
  }
  const current = aggregateHours(currentRows);
  const comparison = aggregateHours(matchedCurrent);
  const last_year = aggregateHours(matchedPrior);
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
    comparison: {
      current: comparison.hourly,
      days: comparison.days,
      storeDays: matchedKeys.size,
      partial:
        matchedKeys.size !== currentKeys.size ||
        matchedKeys.size !== priorKeys.size,
    },
  };
}
