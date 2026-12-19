import type { DailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getAccessExecution } from "../accessV2/runtime";
import {
  calendarFor,
  compareStore,
  comparisonWindow,
  EDGE_DAYS,
  normalize,
  readDailyStores,
  storeAuthorization,
  type Amount,
  type ComparisonCalendar,
  type PairedAmounts,
  type StoreInput,
} from "./dailyComparison";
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

// Keep the full totals and comparable amounts separate, even for one store.
// Current and prior are distinct maps because a 53-week fiscal year overlaps LY.
export function storeHorizons(
  bounds: DailyFlashFiscalBounds,
  store: StoreInput,
  calendar: ComparisonCalendar = {},
  window = comparisonWindow(bounds.ytd.startDate, bounds.ytd.endDate),
  pairs = compareStore(window, store, calendar),
) {
  const starts = {
    PTD: bounds.ptd.startDate,
    QTD: bounds.qtd.startDate,
    YTD: bounds.ytd.startDate,
  };
  const result = horizons.map(empty);
  const paired = new Map(pairs.map((p) => [p.date, p]));
  for (let i = EDGE_DAYS; i < window.current.length - EDGE_DAYS; i++) {
    const date = window.current[i];
    if (date < bounds.ytd.startDate || !store.authorized(date, false)) continue;
    const today = store.current.get(date);
    const pair = paired.get(date);
    for (const part of result) {
      if (date < starts[part.horizon]) continue;
      part.netCents += today?.netCents ?? 0;
      part.checks += today?.checks ?? 0;
      const coverage = part.coverage;
      coverage.storeCount = 1;
      if (!pair) {
        coverage.excludedDays++;
        continue;
      }
      coverage.eligibleDays++;
      coverage.comparisonStart ??= date;
      coverage.matchedDays++;
      part.matchedNetCents += pair.netCents;
      part.priorNetCents += pair.priorNetCents;
    }
  }
  return result;
}

// Include selected stores even if neither year has reported sales.
function horizonRoster(brand: SalesBrand, storeNumbers?: number[]) {
  const access = getAccessExecution();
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
    const store: StoreInput = {
      storeKey,
      current: new Map(),
      prior: new Map(),
      authorized: storeAuthorization(brand, id),
    };
    stores.set(storeKey, store);
    return store;
  }
  for (const number of storeNumbers ?? []) add(String(number));
  return { stores, add };
}

export function buildSalesHorizons(
  brand: SalesBrand,
  bounds: DailyFlashFiscalBounds,
  current: HorizonDay[],
  prior: HorizonDay[],
  storeNumbers?: number[],
) {
  const { stores, add } = horizonRoster(brand, storeNumbers);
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
  return aggregateHorizons(brand, bounds, stores.values());
}

// Use exactly the same sources, scoped opening history and gap context as
// the rolling cards. A single read covers both years, even if they overlap.
export async function readSharedSalesHorizons(
  brand: Exclude<SalesBrand, "mooyah">,
  bounds: DailyFlashFiscalBounds,
  storeNumbers?: number[],
) {
  const { stores } = horizonRoster(brand, storeNumbers);
  const loaded = await readDailyStores(
    brand,
    bounds.ytd.startDate,
    bounds.ytd.endDate,
    storeNumbers,
  );
  for (const store of loaded.values()) {
    if (!storeNumbers || stores.has(store.storeKey))
      stores.set(store.storeKey, store);
  }
  return aggregateHorizons(brand, bounds, stores.values());
}

function aggregateHorizons(
  brand: SalesBrand,
  bounds: DailyFlashFiscalBounds,
  stores: Iterable<StoreInput>,
) {
  const totals = horizons.map(empty);
  const window = comparisonWindow(bounds.ytd.startDate, bounds.ytd.endDate);
  for (const store of stores) {
    const parts = storeHorizons(
      bounds,
      store,
      calendarFor(brand, store.storeKey),
      window,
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

export type ComparisonEdge = StoreDate & {
  previous: boolean;
  observed: boolean;
};

// MOOYAH applies store filters in the browser. Send only additive amounts
// from authorized date pairs, without exposing any out-of-range reports.
export function mooyahComparisons(
  report: ReportSide & {
    date: string;
    start: string;
    stores: { id: number; storeKey: string }[];
    comparison: ReportSide | null;
    comparisonEdges?: ComparisonEdge[];
    comparisonStarts?: StoreDate[];
  },
  bounds?: DailyFlashFiscalBounds,
) {
  function index(side: ReportSide | null, previous: boolean) {
    const expected = new Map<number, Set<string>>();
    const actual = new Map<number, Map<string, Amount>>();
    function allow(row: StoreDate) {
      if (!expected.has(row.storeId)) expected.set(row.storeId, new Set());
      expected.get(row.storeId)!.add(row.date);
    }
    function add(row: StoreDate & Amount) {
      if (!actual.has(row.storeId)) actual.set(row.storeId, new Map());
      actual.get(row.storeId)!.set(row.date, row);
    }
    for (const row of side?.expected ?? []) allow(row);
    for (const row of side?.days ?? []) add(row);
    for (const row of report.comparisonEdges ?? []) {
      if (row.previous !== previous) continue;
      allow(row);
      // Outside the requested interval only the presence of a report matters.
      if (row.observed) add({ ...row, netCents: 0, checks: 0 });
    }
    return { expected, actual };
  }
  const current = index(report, false);
  const prior = index(report.comparison, true);
  const starts = new Map(
    report.comparisonStarts?.map((r) => [r.storeId, r.date]),
  );
  const window = comparisonWindow(report.start, report.date);
  const dailyComparisons: (PairedAmounts & { storeId: number })[] = [];
  const firstKpiDate =
    window.current[Math.max(EDGE_DAYS, window.current.length - EDGE_DAYS - 90)];
  const horizonComparisons = report.stores.flatMap(({ id, storeKey }) => {
    if (!current.expected.has(id)) return [];
    const store: StoreInput = {
      storeKey,
      firstPositiveDate: starts.get(id),
      current: current.actual.get(id) ?? new Map(),
      prior: prior.actual.get(id) ?? new Map(),
      authorized: (date, previous) =>
        (previous ? prior : current).expected.get(id)?.has(date) ?? false,
    };
    const calendar = calendarFor("mooyah", storeKey);
    const pairs = compareStore(window, store, calendar);
    for (const pair of pairs)
      if (pair.date >= firstKpiDate)
        dailyComparisons.push({ storeId: id, ...pair });
    if (!bounds) return [];
    return storeHorizons(bounds, store, calendar, window, pairs)
      .filter((part) => part.coverage.storeCount > 0)
      .map((part) => ({ storeId: id, ...part }));
  });
  return {
    dailyComparisons,
    horizonComparisons: bounds ? horizonComparisons : undefined,
  };
}
