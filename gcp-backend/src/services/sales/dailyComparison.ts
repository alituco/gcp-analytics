import { pool } from "../../config/db";
import { getAccessScope } from "../accessV2/runtime";
import { isStoreDateAuthorized } from "../accessV2/scope";
import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../accessV2/sqlScope";
import type { SalesBrand } from "./dashboardSources";

export const GAP_LIMIT = 7;
export const EDGE_DAYS = GAP_LIMIT - 1;
const OFFSET = 52 * 7;
const DAY = 86400000;
const zero = { netCents: 0, checks: 0 };

export type Amount = typeof zero;
export type ComparisonCalendar = {
  comparableFrom?: string;
  closedDates?: readonly string[];
};
export type StoreInput = {
  storeKey: string;
  // An authorized sale outside the loaded dates can establish that a
  // leading $0 is a real trading day. Never infer opening from check counts.
  firstPositiveDate?: string;
  current: Map<string, Amount>;
  prior: Map<string, Amount>;
  authorized: (date: string, previous: boolean) => boolean;
};
export type PairedAmounts = Amount & {
  date: string;
  priorNetCents: number;
  priorChecks: number;
};
export type DailyComparison = PairedAmounts & {
  storeId: number;
  storeKey: string;
  comp: boolean;
};

export const normalize = (key: string) => key.replace(/^0+(?=\d+$)/, "");

const calendars: Partial<
  Record<SalesBrand, Record<string, ComparisonCalendar>>
> = {
  mooyah: {
    // South Jordan opened on April 7, 2025. Earlier test checks are not a baseline.
    // https://www.utahbusiness.com/press-releases/2025/04/15/mooyah-burgers-fries-and-shakes-south-jordan-community-new-location/
    "359": { comparableFrom: "2026-04-06" },
  },
};
export function calendarFor(
  brand: SalesBrand,
  key: string,
): ComparisonCalendar {
  return calendars[brand]?.[normalize(key)] ?? {};
}

function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
}

// Match the Daily Sales 9am Pacific release. An ongoing gap must reach
// seven completed dates before it can invalidate the earlier six.
export function completedThrough(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const { year, month, day, hour } = Object.fromEntries(
    parts.map((p) => [p.type, p.value]),
  );
  return shift(`${year}-${month}-${day}`, Number(hour) >= 9 ? -1 : -2);
}

export function withGapContext(range: { startDate: string; endDate: string }) {
  return {
    startDate: shift(range.startDate, -EDGE_DAYS),
    endDate: shift(range.endDate, EDGE_DAYS),
  };
}

export function comparisonWindow(
  startDate: string,
  endDate: string,
  through = completedThrough(),
) {
  const context = withGapContext({ startDate, endDate });
  const current: string[] = [];
  const prior: string[] = [];
  for (
    let d = Date.parse(context.startDate);
    d <= Date.parse(context.endDate);
    d += DAY
  ) {
    current.push(new Date(d).toISOString().slice(0, 10));
    prior.push(new Date(d - OFFSET * DAY).toISOString().slice(0, 10));
  }
  return { current, prior, through };
}

// Six dates on either side suffice for classifying gaps. The start of
// trading is a separate condition and can be much earlier than this window.
// Access boundaries break continuity; no missing permission becomes a zero.
function amounts(
  dates: string[],
  through: string,
  store: StoreInput,
  previous: boolean,
  calendar: ComparisonCalendar,
) {
  const facts = previous ? store.prior : store.current;
  const values: (Amount | undefined)[] = Array(dates.length);
  let last = -1;
  function closeGap(stop: number) {
    if (last >= 0 && stop - last - 1 < GAP_LIMIT)
      values.fill(zero, last + 1, stop);
  }
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    if (!store.authorized(d, previous)) {
      last = -1;
      continue;
    }
    const value =
      facts.get(d) ?? (calendar.closedDates?.includes(d) ? zero : undefined);
    if (value) {
      closeGap(i);
      values[i] = value;
      last = i;
    }
    if (d === through) {
      closeGap(i + 1);
      last = -1;
    }
  }
  return values;
}

export function compareStore(
  window: ReturnType<typeof comparisonWindow>,
  store: StoreInput,
  calendar: ComparisonCalendar,
) {
  // LY is always the earlier half of each pair. Applying the cutoff there
  // protects both sides without resetting trading history each fiscal year.
  let firstSale = store.firstPositiveDate;
  if (!firstSale) {
    for (const [date, value] of store.prior) {
      if (
        value.netCents > 0 &&
        (!firstSale || date < firstSale) &&
        store.authorized(date, true)
      )
        firstSale = date;
    }
  }
  if (!firstSale) return [];
  const current = amounts(
    window.current,
    window.through,
    store,
    false,
    calendar,
  );
  const prior = amounts(window.prior, window.through, store, true, calendar);
  const pairs: PairedAmounts[] = [];
  for (let i = EDGE_DAYS; i < window.current.length - EDGE_DAYS; i++) {
    const date = window.current[i];
    const ty = current[i],
      ly = prior[i];
    if (
      window.prior[i] < firstSale ||
      !ty ||
      !ly ||
      (calendar.comparableFrom && date < calendar.comparableFrom)
    )
      continue;
    pairs.push({
      date,
      netCents: ty.netCents,
      checks: ty.checks,
      priorNetCents: ly.netCents,
      priorChecks: ly.checks,
    });
  }
  return pairs;
}

export function storeAuthorization(brand: SalesBrand, id: number | undefined) {
  const scope = getAccessScope(brand);
  if (!scope) return () => true;
  const scoped = {
    ...scope,
    windows: scope.windows.filter((w) => w.storeId === id),
  };
  if (
    scoped.windows.some(
      (w) => w.startDate === null && w.endDateExclusive === null,
    )
  )
    return () => true;
  return (date: string) =>
    id !== undefined && isStoreDateAuthorized(scoped, id, date);
}

// Dunn and Rusty filter stores on the server. MOOYAH uses the same
// compareStore calculation on its already scoped, reviewed Plum/PAR rows.
export async function readDailyStores(
  brand: Exclude<SalesBrand, "mooyah">,
  startDate: string,
  endDate: string,
  storeNumbers?: number[],
) {
  const stores = new Map<number, StoreInput & { comp: boolean }>();
  if (storeNumbers?.length === 0) return stores;
  const range = withGapContext({ startDate, endDate });
  const { rows } = await queryWithAccessScope<{
    id: string;
    store_key: string;
    comp: boolean;
    day: string;
    cents: string;
    checks: number;
  }>(
    pool,
    brand,
    `
    SELECT s.id,s.store_key,s.comp,d.business_date::text AS day,
           d.net_sales_cents AS cents,d.trans_count AS checks
    FROM sales_history.sales_daily d JOIN public.stores s
      ON s.id=d.store_id AND s.brand_key=d.brand_key
    WHERE d.brand_key=$1 AND d.net_sales_cents IS NOT NULL
      AND (d.business_date BETWEEN $2::date AND $3::date OR
           d.business_date BETWEEN $2::date-${OFFSET} AND $3::date-${OFFSET})
      AND ($4::text[] IS NULL OR coalesce(nullif(ltrim(s.store_key,'0'),''),'0')=ANY($4::text[]))
      AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
    `,
    [brand, range.startDate, range.endDate, storeNumbers?.map(String) ?? null],
  );
  const ids = new Map<string, number>();
  const earliest = new Map<number, { day: string; cents: string }>();
  for (const row of rows) {
    const id = Number(row.id);
    let store = stores.get(id);
    if (!store) {
      const storeKey = normalize(row.store_key);
      if (ids.has(storeKey))
        throw new Error(
          "Ambiguous numeric store identity in authorized source",
        );
      ids.set(storeKey, id);
      const facts = new Map<string, Amount>();
      store = {
        storeKey,
        comp: row.comp,
        current: facts,
        prior: facts,
        authorized: storeAuthorization(brand, id),
      };
      stores.set(id, store);
    }
    store.current.set(row.day, {
      netCents: Number(row.cents),
      checks: Number(row.checks),
    });
    const first = earliest.get(id);
    if (!first || row.day < first.day) earliest.set(id, row);
  }

  // Only a nonpositive first observation in the LY window is ambiguous.
  // Check just those stores in one batch. A positive first row already
  // establishes trading for all subsequent dates in the window.
  const priorEnd = shift(endDate, -OFFSET);
  const ambiguous = [...earliest]
    .filter(([, row]) => row.day <= priorEnd && Number(row.cents) <= 0)
    .map(([id]) => id);
  if (ambiguous.length) {
    const earlier = await queryWithAccessScope<{
      store_id: string;
      day: string;
    }>(
      pool,
      brand,
      `SELECT d.store_id, min(d.business_date)::text AS day
       FROM sales_history.sales_daily d
       WHERE d.brand_key=$1 AND d.store_id=ANY($2::bigint[])
         AND d.business_date < $3::date AND d.net_sales_cents > 0
         AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
       GROUP BY d.store_id`,
      [brand, ambiguous, shift(range.startDate, -OFFSET)],
    );
    for (const row of earlier.rows)
      stores.get(Number(row.store_id))!.firstPositiveDate = row.day;
  }
  return stores;
}

export async function readDailyComparisons(
  brand: Exclude<SalesBrand, "mooyah">,
  startDate: string,
  endDate: string,
  storeNumbers?: number[],
): Promise<DailyComparison[]> {
  const stores = await readDailyStores(brand, startDate, endDate, storeNumbers);
  const window = comparisonWindow(startDate, endDate);
  const result: DailyComparison[] = [];
  for (const [storeId, store] of stores) {
    for (const pair of compareStore(
      window,
      store,
      calendarFor(brand, store.storeKey),
    )) {
      result.push({
        ...pair,
        storeId,
        storeKey: store.storeKey,
        comp: store.comp,
      });
    }
  }
  return result;
}

export function sumDailyComparisons(
  rows: readonly DailyComparison[],
  storeNumbers?: number[],
) {
  const scope = storeNumbers && new Set(storeNumbers.map(String));
  const stores = new Set<number>();
  let netCents = 0,
    checks = 0,
    priorNetCents = 0,
    priorChecks = 0;
  for (const row of rows) {
    if (scope && !scope.has(row.storeKey)) continue;
    stores.add(row.storeId);
    netCents += row.netCents;
    checks += row.checks;
    priorNetCents += row.priorNetCents;
    priorChecks += row.priorChecks;
  }
  return {
    netCents,
    checks,
    priorNetCents,
    priorChecks,
    storeCount: stores.size,
  };
}
