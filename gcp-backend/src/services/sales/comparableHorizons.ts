import type { DailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getAccessExecution, getAccessScope } from "../accessV2/runtime";
import { isStoreDateAuthorized } from "../accessV2/scope";
import type { SalesBrand } from "./dashboardSources";

type Horizon = "PTD" | "QTD" | "YTD";
const horizons = ["PTD", "QTD", "YTD"] as const;

export type HorizonDay = {
  storeKey: string;
  date: string;
  netCents: number;
  checks: number;
};

export type HorizonCoverage = {
  matchedDays: number;
  eligibleDays: number;
  excludedDays: number;
  comparisonStart: string | null;
  storeCount: number;
};

type ComparisonCalendar = {
  comparableFrom?: string;
  closedDates?: readonly string[];
};

// Keys are store numbers within a brand. Dates are business dates, inclusive.
// Only enter verified exceptions. An absent report does not establish a closure.
const calendars: Partial<
  Record<SalesBrand, Record<string, ComparisonCalendar>>
> = {
  mooyah: {
    // South Jordan opened for service April 7, 2025. Its first 52-week
    // comparison starts April 6, 2026. Earlier test checks aren't a baseline.
    // https://www.utahbusiness.com/press-releases/2025/04/15/mooyah-burgers-fries-and-shakes-south-jordan-community-new-location/
    "359": { comparableFrom: "2026-04-06" },
  },
};

const normalize = (key: string) => key.replace(/^0+(?=\d+$)/, "");

type Amount = Pick<HorizonDay, "netCents" | "checks">;
type StoreInput = {
  storeKey: string;
  current: Map<string, Amount>;
  prior: Map<string, Amount>;
  authorized: (date: string, previous: boolean) => boolean;
};

function empty(horizon: Horizon) {
  return {
    horizon,
    netCents: 0,
    checks: 0,
    matchedNetCents: 0,
    priorNetCents: 0,
    coverage: {
      matchedDays: 0,
      eligibleDays: 0,
      excludedDays: 0,
      comparisonStart: null,
      storeCount: 0,
    } as HorizonCoverage,
  };
}

function calendarDays(bounds: DailyFlashFiscalBounds) {
  const cursor = new Date(bounds.ytd.startDate + "T00:00:00Z");
  const prior = new Date(bounds.lyYtd.startDate + "T00:00:00Z");
  const end = new Date(bounds.ytd.endDate + "T00:00:00Z");
  const days = [];
  while (cursor <= end) {
    days.push({
      date: cursor.toISOString().slice(0, 10),
      lastYear: prior.toISOString().slice(0, 10),
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    prior.setUTCDate(prior.getUTCDate() + 1);
  }
  return days;
}

// Keep the full totals and comparable amounts separate, even for one store.
// Current and prior are distinct maps because a 53-week fiscal year overlaps LY.
export function storeHorizons(
  bounds: DailyFlashFiscalBounds,
  store: StoreInput,
  calendar: ComparisonCalendar = {},
  dates = calendarDays(bounds),
) {
  const starts = {
    PTD: bounds.ptd.startDate,
    QTD: bounds.qtd.startDate,
    YTD: bounds.ytd.startDate,
  };
  const result = horizons.map(empty);
  for (const { date, lastYear } of dates) {
    if (!store.authorized(date, false)) continue;
    const today = store.current.get(date);
    const eligible =
      (!calendar.comparableFrom || date >= calendar.comparableFrom) &&
      store.authorized(lastYear, true);
    // A real observation always wins, even if a scheduled closure was recorded.
    const net =
      today?.netCents ?? (calendar.closedDates?.includes(date) ? 0 : undefined);
    const previous = eligible
      ? (store.prior.get(lastYear)?.netCents ??
        (calendar.closedDates?.includes(lastYear) ? 0 : undefined))
      : undefined;
    for (const part of result) {
      if (date < starts[part.horizon]) continue;
      part.netCents += today?.netCents ?? 0;
      part.checks += today?.checks ?? 0;
      const coverage = part.coverage;
      coverage.storeCount = 1;
      if (!eligible) {
        coverage.excludedDays++;
        continue;
      }
      coverage.eligibleDays++;
      coverage.comparisonStart ??= date;
      if (net === undefined || previous === undefined) continue;
      coverage.matchedDays++;
      part.matchedNetCents += net;
      part.priorNetCents += previous;
    }
  }
  return result;
}

// Rusty and Dunn already select their reporting stores on the server.
export function buildSalesHorizons(
  brand: SalesBrand,
  bounds: DailyFlashFiscalBounds,
  current: HorizonDay[],
  prior: HorizonDay[],
  storeNumbers?: number[],
) {
  const access = getAccessExecution();
  const scope = getAccessScope(brand);
  // The legacy dashboards send numeric store numbers. Never combine two
  // different stores whose padded keys normalize to the same number.
  const ids = new Map<string, number>();
  for (const store of access?.loaded.stores ?? []) {
    if (store.brandKey !== brand) continue;
    const key = normalize(store.storeKey);
    if (ids.has(key) && ids.get(key) !== store.storeId)
      throw new Error("Ambiguous numeric store identity in authorized source");
    ids.set(key, store.storeId);
  }
  const stores = new Map<string, StoreInput>();
  function add(key: string) {
    const storeKey = normalize(key);
    const known = stores.get(storeKey);
    if (known) return known;
    const id = ids.get(storeKey);
    const scoped = scope && {
      ...scope,
      windows: scope.windows.filter((w) => w.storeId === id),
    };
    // Most report viewers have no date limit. Reuse the scope decision
    // without parsing every date twice for unrestricted store windows.
    const unrestricted =
      !scoped ||
      scoped.windows.some(
        (w) => w.startDate === null && w.endDateExclusive === null,
      );
    const store: StoreInput = {
      storeKey,
      current: new Map(),
      prior: new Map(),
      authorized: (date) =>
        unrestricted ||
        (id !== undefined && isStoreDateAuthorized(scoped, id, date)),
    };
    stores.set(storeKey, store);
    return store;
  }
  for (const number of storeNumbers ?? []) add(String(number));
  for (const [side, rows] of [
    ["current", current],
    ["prior", prior],
  ] as const) {
    for (const row of rows) {
      const store = storeNumbers
        ? stores.get(normalize(row.storeKey))
        : add(row.storeKey);
      store?.[side].set(row.date, row);
    }
  }
  const totals = horizons.map(empty);
  const dates = calendarDays(bounds);
  for (const store of stores.values()) {
    const parts = storeHorizons(
      bounds,
      store,
      calendars[brand]?.[store.storeKey],
      dates,
    );
    parts.forEach((part, i) => {
      const sum = totals[i];
      sum.netCents += part.netCents;
      sum.checks += part.checks;
      sum.matchedNetCents += part.matchedNetCents;
      sum.priorNetCents += part.priorNetCents;
      const coverage = sum.coverage;
      coverage.storeCount += part.coverage.storeCount;
      coverage.excludedDays += part.coverage.excludedDays;
      coverage.matchedDays += part.coverage.matchedDays;
      coverage.eligibleDays += part.coverage.eligibleDays;
      const start = part.coverage.comparisonStart;
      if (
        start &&
        (!coverage.comparisonStart || start < coverage.comparisonStart)
      )
        coverage.comparisonStart = start;
    });
  }
  return totals.map(
    ({
      horizon,
      netCents,
      checks,
      matchedNetCents,
      priorNetCents,
      coverage,
    }) => ({
      horizon,
      sales: netCents / 100,
      trafficCount: checks,
      coverage,
      varianceToLY:
        priorNetCents === 0
          ? null
          : Math.round(
              ((matchedNetCents - priorNetCents) / Math.abs(priorNetCents)) *
                1000,
            ) / 10,
      varianceToIndustry: 0,
    }),
  );
}

type StoreDate = { storeId: number; date: string };
type ReportSide = { expected: StoreDate[]; days: (StoreDate & Amount)[] };

// MOOYAH's dashboard filters stores in the browser. Send additive, scoped
// amounts per store so any selection can use the same matched-day policy.
export function mooyahStoreHorizons(
  bounds: DailyFlashFiscalBounds,
  report: ReportSide & {
    stores: { id: number; storeKey: string }[];
    comparison: ReportSide | null;
  },
) {
  function index(side: ReportSide | null) {
    const expected = new Map<number, Set<string>>();
    const actual = new Map<number, Map<string, Amount>>();
    for (const row of side?.expected ?? []) {
      if (!expected.has(row.storeId)) expected.set(row.storeId, new Set());
      expected.get(row.storeId)!.add(row.date);
    }
    for (const row of side?.days ?? []) {
      if (!actual.has(row.storeId)) actual.set(row.storeId, new Map());
      actual.get(row.storeId)!.set(row.date, row);
    }
    return { expected, actual };
  }
  const current = index(report);
  const prior = index(report.comparison);
  const dates = calendarDays(bounds);
  return report.stores.flatMap(({ id, storeKey }) => {
    if (!current.expected.has(id)) return [];
    const store: StoreInput = {
      storeKey,
      current: current.actual.get(id) ?? new Map(),
      prior: prior.actual.get(id) ?? new Map(),
      authorized: (date, previous) =>
        (previous ? prior : current).expected.get(id)?.has(date) ?? false,
    };
    return storeHorizons(
      bounds,
      store,
      calendars.mooyah?.[normalize(storeKey)],
      dates,
    )
      .filter((part) => part.coverage.storeCount > 0)
      .map((part) => ({ storeId: id, ...part }));
  });
}
