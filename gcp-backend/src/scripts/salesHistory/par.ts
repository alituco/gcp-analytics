import { readFileSync } from "node:fs";
import { join } from "node:path";

type Row = Record<string, string>;
type Totals = { net_cents: number; gross_cents: number; trans_count: number };
type Store = {
  store_number: string;
  store_name: string;
  par_location_code: string | null;
};
type Period = Store &
  Totals & {
    period_start: string;
    period_end: string;
    daily_rows: number | null;
    hourly_net_cents: number | null;
    hourly_orders: number | null;
  };
type Day = Store & Totals & { business_date: string };
type Hour = Pick<Period, "period_start" | "period_end" | "store_number"> & {
  hour: number;
  net_cents: number;
  guests: number;
  orders: number;
};

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`PAR archive: ${message}`);
}

// These exports contain single-line fields. Reject malformed quotes and line
// breaks inside fields instead of accidentally shifting a store or amount.
function csv(dir: string, name: string): Row[] {
  const lines = readFileSync(join(dir, name), "utf8")
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split(/\r?\n/);
  const columns = lines.shift()!.split(",");
  check(
    lines.length &&
      new Set(columns).size === columns.length &&
      columns.every((c) => /^[a-z_]+$/.test(c)),
    `${name} has a missing or invalid header or no data`,
  );
  return lines.map((line, i) => {
    const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
    const values: string[] = [];
    let more: boolean;
    do {
      const match = cell.exec(line);
      check(match, `${name} malformed CSV on line ${i + 2}`);
      values.push(
        match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'),
      );
      more = match[3] === ",";
    } while (more);
    check(
      values.length === columns.length,
      `${name} wrong column count on line ${i + 2}`,
    );
    return Object.fromEntries(
      columns.map((key, index) => [key, values[index]]),
    );
  });
}

function count(value: string) {
  check(
    /^\d+$/.test(value) && Number.isSafeInteger(Number(value)),
    "invalid count",
  );
  return Number(value);
}

function cents(value: string) {
  check(/^-?\d+\.\d{2}$/.test(value), "invalid dollar amount");
  const n = Number(value.replace(".", ""));
  check(Number.isSafeInteger(n), "amount exceeds integer precision");
  return n;
}

function totals(row: Row): Totals {
  return {
    net_cents: cents(row.net_sales_usd),
    gross_cents: cents(row.gross_sales_usd),
    trans_count: count(row.transactions),
  };
}

function store(row: Row) {
  const n = count(row.store_number);
  check(
    n > 0 && row.store_name?.trim() && !row.store_name.includes("\uFFFD"),
    "invalid store",
  );
  return { store_number: String(n), store_name: row.store_name.trim() };
}

function unique(keys: Set<string>, key: string) {
  check(!keys.has(key), `duplicate ${key}`);
  keys.add(key);
}

/** Read the completed PAR exports. Annual reports, dated sales, and
 * period hour totals each reconcile against their own control totals.
 */
export function readParArchive(historyDir: string, currentDir: string) {
  const periods: Period[] = [],
    days: Day[] = [],
    hours: Hour[] = [];
  const identities = new Map<string, Store>();
  const codes = new Map<string, string>();
  const seen = new Set<string>();
  const byPeriod = new Map<
    string,
    { period: Period; dates: Day[]; bins: Hour[]; coverage?: Row }
  >();
  function addPeriod(period: Period, coverage?: Row) {
    const key = period.period_start.slice(0, 4) + "/" + period.store_number;
    unique(seen, key);
    periods.push(period);
    byPeriod.set(key, { period, dates: [], bins: [], coverage });
  }
  for (const row of csv(historyDir, "annual-sales-by-store.csv")) {
    const { year, par_location_code: code, daily_status: status } = row;
    check(year === "2024" || year === "2025", "unexpected annual period");
    check(/^\d+$/.test(code), "invalid location code");
    const location = { ...store(row), par_location_code: code };
    const id = location.store_number;
    const old = identities.get(id);
    check(
      !old ||
        (old.par_location_code === code &&
          old.store_name === location.store_name),
      `location changed for ${id}`,
    );
    check(
      !codes.has(code) || codes.get(code) === id,
      `ambiguous location code ${code}`,
    );
    identities.set(id, location);
    codes.set(code, id);
    const verified = status === "Verified";
    check(
      (verified && count(row.daily_rows) > 0) ||
        (status === "Pending" && row.daily_rows === ""),
      `invalid annual coverage for ${id}`,
    );
    addPeriod({
      ...location,
      ...totals(row),
      period_start: year + "-01-01",
      period_end: year + "-12-31",
      daily_rows: verified ? count(row.daily_rows) : null,
      hourly_net_cents: null,
      hourly_orders: null,
    });
  }

  // The current CSV omits location codes. Reuse only the unique verified
  // number + name mapping from the historical file, never a padded store ID.
  for (const row of csv(currentDir, "store-coverage.csv")) {
    const location = store(row);
    const id = location.store_number;
    unique(seen, "coverage/" + id);
    if (row.daily_report_status !== "Reported") {
      check(
        ["No rows returned", "Report failed"].includes(
          row.daily_report_status,
        ) &&
          row.reported_days === "0" &&
          !row.transactions &&
          !row.net_sales_usd &&
          !row.gross_sales_usd &&
          !row.hour_of_day_net_usd &&
          !row.hourly_orders,
        `unexpected coverage for ${id}`,
      );
      continue;
    }
    const old = identities.get(id);
    check(
      !old || old.store_name === location.store_name,
      `location changed for ${id}`,
    );
    const period = {
      ...location,
      ...totals(row),
      par_location_code: old?.par_location_code ?? null,
      period_start: "2026-01-01",
      period_end: "2026-12-10",
      daily_rows: count(row.reported_days),
      hourly_net_cents: cents(row.hour_of_day_net_usd),
      hourly_orders: count(row.hourly_orders),
    };
    check(
      period.daily_rows > 0 &&
        period.hourly_net_cents - period.net_cents ===
          cents(row.hourly_minus_daily_usd) &&
        String(period.hourly_orders - period.trans_count) ===
          row.hourly_minus_daily_orders,
      `incorrect coverage differences for ${id}`,
    );
    addPeriod(period, row);
  }

  function lookup(row: Row, year: string) {
    const location = store(row);
    const entry = byPeriod.get(year + "/" + location.store_number);
    check(
      entry?.period.daily_rows &&
        entry.period.store_name === location.store_name,
      `no verified summary for ${year}/${location.store_number}`,
    );
    return entry;
  }
  // An unfinished day may be present in its own file. Never glob daily exports.
  for (const [dir, name, history] of [
    [historyDir, "daily-sales-partial.csv", true],
    [currentDir, "daily-sales-2026-01-01--12-10.csv", false],
  ] as const) {
    for (const row of csv(dir, name)) {
      const date = row.business_date;
      check(
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
          Number.isFinite(Date.parse(date)) &&
          new Date(date).toISOString().slice(0, 10) === date,
        "invalid business date",
      );
      const { period, dates } = lookup(row, date.slice(0, 4));
      const { store_number, store_name, par_location_code } = period;
      check(
        (history ? date < "2026-01-01" : date >= "2026-01-01") &&
          date >= period.period_start &&
          date <= period.period_end,
        `out of range date ${date}`,
      );
      check(
        history
          ? row.par_location_code === par_location_code
          : row.par_location_code === undefined ||
              row.par_location_code === par_location_code,
        `wrong location code for ${store_number}`,
      );
      unique(seen, date + "/" + store_number);
      const day = {
        business_date: date,
        store_number,
        store_name,
        par_location_code,
        ...totals(row),
      };
      dates.push(day);
      days.push(day);
    }
  }
  for (const row of csv(
    currentDir,
    "hour-of-day-totals-2026-01-01--12-10.csv",
  )) {
    const { period, bins } = lookup(row, "2026");
    const { period_start, period_end, store_number } = period;
    check(
      row.period_start === period_start &&
        row.period_end === period_end &&
        /^(?:[01]\d|2[0-3]):00$/.test(row.hour_start_local),
      "invalid hour or period",
    );
    const hour = Number(row.hour_start_local.slice(0, 2));
    unique(seen, `hour/${store_number}/${hour}`);
    const bin = {
      period_start,
      period_end,
      store_number,
      hour,
      net_cents: cents(row.net_sales_usd),
      orders: count(row.orders),
      guests: count(row.guests),
    };
    hours.push(bin);
    bins.push(bin);
  }
  for (const [key, { period, dates, bins, coverage }] of byPeriod) {
    if (period.daily_rows === null) continue;
    check(
      dates.length === period.daily_rows,
      `wrong daily row count for ${key}`,
    );
    for (const metric of ["net_cents", "gross_cents", "trans_count"] as const) {
      check(
        dates.reduce((sum, d) => sum + d[metric], 0) === period[metric],
        `daily ${metric} mismatch for ${key}`,
      );
    }
    if (!coverage) continue;
    const calendar = dates.map((d) => d.business_date).sort();
    check(
      calendar[0] === coverage.first_date &&
        calendar.at(-1) === coverage.last_date,
      `coverage date mismatch for ${key}`,
    );
    check(
      bins.length &&
        bins.reduce((n, h) => n + h.net_cents, 0) === period.hourly_net_cents &&
        bins.reduce((n, h) => n + h.orders, 0) === period.hourly_orders,
      `hourly totals mismatch for ${key}`,
    );
  }
  return { days, periods, hours };
}
