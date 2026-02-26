// Range-aware daily trend cache (per day, per brand+storeIds)

export type DailyTotalsRow = {
  busi_date: string;
  net_sales_cents: number;
  check_count: number;
};

type CacheEntry = {
  expiresAt: number;
  row: DailyTotalsRow | null;
};

const TTL_SECONDS = Number(
  process.env.DAILY_TREND_CACHE_TTL_SECONDS ?? "14400",
);
const MAX_ENTRIES = Number(process.env.DAILY_TREND_CACHE_MAX_ENTRIES ?? "5000");
const CACHE_ENABLED = Number.isFinite(TTL_SECONDS) && TTL_SECONDS > 0;

const cache = new Map<string, CacheEntry>();

function cacheKey(prefix: string, ymd: string): string {
  return `${prefix}:${ymd}`;
}

function nowMs() {
  return Date.now();
}

function getCached(
  prefix: string,
  ymd: string,
): DailyTotalsRow | null | undefined {
  if (!CACHE_ENABLED) return undefined;
  const key = cacheKey(prefix, ymd);
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= nowMs()) {
    cache.delete(key);
    return undefined;
  }
  return entry.row; // can be null sentinel
}

function setCached(prefix: string, ymd: string, row: DailyTotalsRow | null) {
  if (!CACHE_ENABLED) return;
  const key = cacheKey(prefix, ymd);
  cache.set(key, { expiresAt: nowMs() + TTL_SECONDS * 1000, row });
  if (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (oldestKey) cache.delete(oldestKey);
  }
}

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return toYMD(d);
}

function listDates(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  let cur = startDate;
  while (cur <= endDate) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

function groupMissingDates(
  missing: string[],
): Array<{ start: string; end: string }> {
  if (missing.length === 0) return [];
  const ranges: Array<{ start: string; end: string }> = [];
  let start = missing[0];
  let prev = missing[0];
  for (let i = 1; i < missing.length; i++) {
    const cur = missing[i];
    const expectedNext = addDays(prev, 1);
    if (cur === expectedNext) {
      prev = cur;
      continue;
    }
    ranges.push({ start, end: prev });
    start = cur;
    prev = cur;
  }
  ranges.push({ start, end: prev });
  return ranges;
}

export async function getCachedDailyTotals(opts: {
  prefix: string; // brand + storeIds key
  startDate: string;
  endDate: string;
  fetchRange: (startDate: string, endDate: string) => Promise<DailyTotalsRow[]>;
}): Promise<DailyTotalsRow[]> {
  const dates = listDates(opts.startDate, opts.endDate);
  const rowsByDate = new Map<string, DailyTotalsRow>();
  const missing: string[] = [];

  for (const d of dates) {
    const cached = getCached(opts.prefix, d);
    if (cached === undefined) {
      missing.push(d);
    } else if (cached) {
      rowsByDate.set(d, cached);
    }
    // cached null => intentionally missing for that day
  }

  if (missing.length > 0) {
    const ranges = groupMissingDates(missing);
    for (const r of ranges) {
      const rows = await opts.fetchRange(r.start, r.end);
      const foundDates = new Set<string>();
      for (const row of rows) {
        if (!row.busi_date) continue;
        rowsByDate.set(row.busi_date, row);
        setCached(opts.prefix, row.busi_date, row);
        foundDates.add(row.busi_date);
      }
      // set null sentinel for dates with no data
      const rangeDates = listDates(r.start, r.end);
      for (const d of rangeDates) {
        if (!foundDates.has(d)) setCached(opts.prefix, d, null);
      }
    }
  }

  return Array.from(rowsByDate.values()).sort((a, b) =>
    a.busi_date < b.busi_date ? -1 : a.busi_date > b.busi_date ? 1 : 0,
  );
}
