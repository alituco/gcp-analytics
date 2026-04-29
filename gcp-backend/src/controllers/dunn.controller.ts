import type { Request, Response } from "express";
import { pool } from "../config/db";
import {
  getDunnDailyTrend,
  getDunnKpis,
  getDunnLeaderboard,
  getDunnQuartiles,
  getDunnSalesChannels,
  getDunnSegments,
  getDunnTimeHorizons,
} from "../services/dunn/dunnDailySales.service";
import {
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";
import type { DaypartSalesResponse } from "../models/dunn.types";

const DUNN_BRAND_KEY = "dunn_brothers";

export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from dunn backend!");
}

function isYMD(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

/** Require explicit UTC YYYY-MM-DD (no defaults). */
function requireAsOf(req: Request, res: Response): string | null {
  const raw = req.query.asOf;
  let asOf = "";
  if (Array.isArray(raw)) {
    const first = raw[0];
    asOf = typeof first === "string" ? first : "";
  } else if (typeof raw === "string") {
    asOf = raw;
  } else {
    asOf = "";
  }
  if (!asOf || !isYMD(asOf)) {
    res.status(400).json({ error: "asOf is required (YYYY-MM-DD)" });
    return null;
  }
  return asOf;
}

function parseStoreIds(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const str = Array.isArray(raw) ? raw.join(",") : String(raw);
  const ids = str
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
  return ids.length > 0 ? ids : undefined;
}

function parseLeadingStoreIdNum(value: string): number | null {
  const match = String(value)
    .trim()
    .match(/^0*([0-9]+)/);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

async function resolveDunnScopedStoreIds(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<number[] | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const scoped = resolveScopedStoreIdNums(
    authz,
    DUNN_BRAND_KEY,
    requestedStoreIds,
  );
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }

  return scoped.storeIds;
}

function toUtcDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

function toYMD(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysUTC(d: Date, deltaDays: number): Date {
  const out = new Date(d);
  out.setUTCDate(out.getUTCDate() + deltaDays);
  return out;
}

function addYearsUTC(d: Date, deltaYears: number): Date {
  const out = new Date(d);
  out.setUTCFullYear(out.getUTCFullYear() + deltaYears);
  return out;
}

type Totals = {
  orders_count: number;
  net_sales: number;
  taxes: number;
  discounts: number;
  gross_sales: number;
  tips: number;
};

type HourlyTotals = {
  orders_count?: number;
  net_sales?: number;
};

type HourlyRow = {
  hour: number;
  net_sales?: number;
  orders_count?: number;
};

type DaypartDefinition = {
  daypart: string;
  window: string;
  startHour: number;
  endHour: number;
};

const DAYPART_DEFINITIONS: DaypartDefinition[] = [
  {
    daypart: "Breakfast",
    window: "5:00am - 10:00am",
    startHour: 5,
    endHour: 10,
  },
  { daypart: "Lunch", window: "10:00am - 2:00pm", startHour: 10, endHour: 14 },
  {
    daypart: "Afternoon",
    window: "2:00pm - 5:00pm",
    startHour: 14,
    endHour: 17,
  },
  { daypart: "Dinner", window: "5:00pm - 9:00pm", startHour: 17, endHour: 21 },
  {
    daypart: "Late Night",
    window: "9:00pm - 5:00am",
    startHour: 21,
    endHour: 5,
  },
];

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function pctChange(cur: number, prev: number): number {
  if (prev === 0) return cur === 0 ? 0 : 100;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
}

async function queryHourly(params: {
  brand: string;
  store: string;
  start: string;
  end: string;
  allowedStoreIds: number[];
}): Promise<{ rows: HourlyRow[]; totals: HourlyTotals }> {
  const { brand, store, start, end, allowedStoreIds } = params;
  const storeFilterSql = store === "ALL" ? "" : " AND store_name = $5 ";

  // hour column is timestamptz; filter by timestamp range for the selected days.
  const sql = `
    SELECT
      EXTRACT(HOUR FROM hour)::int AS hour,
      SUM(net_sales)::float8 AS net_sales,
      SUM(orders_count)::int AS orders_count
    FROM hourly_store_metrics
    WHERE brand = $1
      AND hour >= ($2::date)::timestamptz
      AND hour < (($3::date + 1)::timestamptz)
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($4::int[])
      ${storeFilterSql}
    GROUP BY 1
    ORDER BY 1 ASC
  `;

  const qParams: unknown[] = [brand, start, end, allowedStoreIds];
  if (store !== "ALL") qParams.push(store);

  const result = await pool.query(sql, qParams);

  const totals: HourlyTotals = { orders_count: 0, net_sales: 0 };
  for (const r of result.rows as Array<Record<string, unknown>>) {
    totals.orders_count =
      (totals.orders_count ?? 0) + Number(r.orders_count ?? 0);
    totals.net_sales = (totals.net_sales ?? 0) + Number(r.net_sales ?? 0);
  }
  if (typeof totals.net_sales === "number")
    totals.net_sales = Math.round(totals.net_sales * 100) / 100;

  return { rows: result.rows as HourlyRow[], totals };
}

function resolveDailySalesRange(
  asOf: string,
  range: string,
): { start: string; end: string } {
  const endDateUTC = toUtcDate(asOf);
  switch (range) {
    case "1D":
      return { start: asOf, end: asOf };
    case "1W":
      return { start: toYMD(addDaysUTC(endDateUTC, -6)), end: asOf };
    case "1M":
      return { start: toYMD(addDaysUTC(endDateUTC, -29)), end: asOf };
    case "3M":
      return { start: toYMD(addDaysUTC(endDateUTC, -89)), end: asOf };
    case "YTD":
      return { start: `${asOf.slice(0, 5)}01-01`, end: asOf };
    case "1Y":
      return { start: toYMD(addDaysUTC(endDateUTC, -364)), end: asOf };
    default:
      return { start: toYMD(addDaysUTC(endDateUTC, -29)), end: asOf };
  }
}

async function queryDaypartHourly(params: {
  brand: string;
  start: string;
  end: string;
  allowedStoreIds: number[];
}): Promise<HourlyRow[]> {
  const sql = `
    SELECT
      EXTRACT(HOUR FROM hour)::int AS hour,
      SUM(net_sales)::float8 AS net_sales,
      SUM(orders_count)::int AS orders_count
    FROM hourly_store_metrics
    WHERE brand = $1
      AND hour >= ($2::date)::timestamptz
      AND hour < (($3::date + 1)::timestamptz)
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($4::int[])
    GROUP BY 1
    ORDER BY 1 ASC
  `;

  const result = await pool.query(sql, [
    params.brand,
    params.start,
    params.end,
    params.allowedStoreIds,
  ]);

  return result.rows as HourlyRow[];
}

function getDaypartForHour(hour: number): DaypartDefinition | null {
  const normalizedHour = ((Math.trunc(hour) % 24) + 24) % 24;
  return (
    DAYPART_DEFINITIONS.find((part) => {
      if (part.startHour < part.endHour) {
        return (
          normalizedHour >= part.startHour && normalizedHour < part.endHour
        );
      }
      return normalizedHour >= part.startHour || normalizedHour < part.endHour;
    }) ?? null
  );
}

function aggregateHourlyToDayparts(input: {
  current: HourlyRow[];
  lastYear: HourlyRow[];
}): DaypartSalesResponse[] {
  const daypartMap = new Map(
    DAYPART_DEFINITIONS.map((part) => [
      part.daypart,
      {
        ...part,
        sales: 0,
        traffic: 0,
        lastYearSales: 0,
      },
    ]),
  );

  for (const row of input.current) {
    const part = getDaypartForHour(Number(row.hour));
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.sales += Number(row.net_sales ?? 0);
    bucket.traffic += Number(row.orders_count ?? 0);
  }

  for (const row of input.lastYear) {
    const part = getDaypartForHour(Number(row.hour));
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.lastYearSales += Number(row.net_sales ?? 0);
  }

  const totalSales = [...daypartMap.values()].reduce(
    (sum, row) => sum + row.sales,
    0,
  );

  return DAYPART_DEFINITIONS.map((part) => {
    const row = daypartMap.get(part.daypart);
    const sales = round2(row?.sales ?? 0);
    const traffic = Math.round(row?.traffic ?? 0);
    const lastYearSales = round2(row?.lastYearSales ?? 0);
    return {
      daypart: part.daypart,
      window: part.window,
      sales,
      traffic,
      avgCheck: traffic > 0 ? round2(sales / traffic) : 0,
      salesMixPercent:
        totalSales > 0 ? Math.round((sales / totalSales) * 1000) / 10 : 0,
      lastYearSales,
      salesChangePercent: pctChange(sales, lastYearSales),
    };
  });
}

export async function listStores(req: Request, res: Response) {
  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  const brand = DUNN_BRAND_KEY;
  const { rows } = await pool.query(
    `
    SELECT DISTINCT store_name
    FROM daily_store_metrics
    WHERE brand = $1
      AND store_name IS NOT NULL
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($2::int[])
    ORDER BY store_name ASC
    `,
    [brand, allowedStoreIds],
  );

  res.json({
    brand,
    stores: ["ALL", ...rows.map((r: { store_name: string }) => r.store_name)],
  });
}

// ── Daily Sales (Athena bronze) endpoints ───────────────────────────────────

/** GET /dunn/kpis */
export async function getKpis(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const kpis = await getDunnKpis(asOf, range, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, range, kpis });
  } catch (err) {
    console.error("[dunn/kpis]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/daily-trend */
export async function getDailyTrend(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const dailyTrend = await getDunnDailyTrend(asOf, range, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, range, dailyTrend });
  } catch (err) {
    console.error("[dunn/daily-trend]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/time-horizons */
export async function getTimeHorizons(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const timeHorizons = await getDunnTimeHorizons(asOf, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, timeHorizons });
  } catch (err) {
    console.error("[dunn/time-horizons]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/leaderboard */
export async function getLeaderboard(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const data = await getDunnLeaderboard(asOf, range, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, range, ...data });
  } catch (err) {
    console.error("[dunn/leaderboard]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/sales-channels */
export async function getSalesChannels(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const salesChannels = await getDunnSalesChannels(asOf, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, salesChannels });
  } catch (err) {
    console.error("[dunn/sales-channels]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/daypart-sales */
export async function getDaypartSales(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1D");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const { start, end } = resolveDailySalesRange(asOf, range);
    const lyStart = toYMD(addDaysUTC(toUtcDate(start), -364));
    const lyEnd = toYMD(addDaysUTC(toUtcDate(end), -364));

    const [current, lastYear] = await Promise.all([
      queryDaypartHourly({
        brand: DUNN_BRAND_KEY,
        start,
        end,
        allowedStoreIds: storeIds,
      }),
      queryDaypartHourly({
        brand: DUNN_BRAND_KEY,
        start: lyStart,
        end: lyEnd,
        allowedStoreIds: storeIds,
      }),
    ]);

    const daypartSales = aggregateHourlyToDayparts({ current, lastYear });
    return res.json({ brand: "dunn_brothers", asOf, range, daypartSales });
  } catch (err) {
    console.error("[dunn/daypart-sales]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/**
 * GET /dunn/quartiles
 * - Quartile aggregates are computed brand-wide.
 * - storeIds is used only to identify a focus store for row highlighting.
 */
export async function getQuartiles(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      requestedStoreIds,
    );
    if (!storeIds) return;

    const focusStoreId =
      requestedStoreIds && requestedStoreIds.length === 1
        ? requestedStoreIds[0]
        : storeIds.length === 1
          ? storeIds[0]
          : undefined;

    const quartiles = await getDunnQuartiles(
      asOf,
      range,
      undefined,
      focusStoreId,
    );
    return res.json({ brand: "dunn_brothers", asOf, range, quartiles });
  } catch (err) {
    console.error("[dunn/quartiles]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

/** GET /dunn/segments */
export async function getSegments(req: Request, res: Response) {
  try {
    const asOf = requireAsOf(req, res);
    if (!asOf) return;
    const range = String(req.query.range ?? "1M");
    const storeIds = await resolveDunnScopedStoreIds(
      req,
      res,
      parseStoreIds(req.query.storeIds),
    );
    if (!storeIds) return;

    const segments = await getDunnSegments(asOf, range, storeIds);
    return res.json({ brand: "dunn_brothers", asOf, range, segments });
  } catch (err) {
    console.error("[dunn/segments]", err);
    return res.status(500).json({ error: "internal error" });
  }
}

export async function getDashboard(req: Request, res: Response) {
  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  const brand = DUNN_BRAND_KEY;
  const store = String(req.query.store ?? "ALL");
  if (store !== "ALL") {
    const selectedStoreId = parseLeadingStoreIdNum(store);
    if (!selectedStoreId || !allowedStoreIds.includes(selectedStoreId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unauthorized store selection: ${store}`,
      });
    }
  }

  const days = Math.max(
    1,
    Math.min(60, parseInt(String(req.query.days ?? "7"), 10) || 7),
  );

  // NEW: pretend “today” is whatever asOf says (YYYY-MM-DD)
  const asOfRaw = req.query.asOf ? String(req.query.asOf) : null;
  const endDateUTC =
    asOfRaw && isYMD(asOfRaw) ? toUtcDate(asOfRaw) : new Date(); // fallback
  const end = toYMD(endDateUTC);

  // inclusive range = (days) ending at `end`
  const startDateUTC = addDaysUTC(endDateUTC, -(days - 1));
  const start = toYMD(startDateUTC);

  const endLY = toYMD(addYearsUTC(endDateUTC, -1));
  const startLY = toYMD(addYearsUTC(startDateUTC, -1));

  const storeFilterSql = store === "ALL" ? "" : " AND store_name = $5 ";
  const allowedStoreFilterSql = `
      AND CASE
            WHEN split_part(store_name, ' ', 1) ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(split_part(store_name, ' ', 1), '0'), ''), '0')::int
            ELSE NULL
          END = ANY($4::int[])
  `;

  // current daily
  const curDailyParams: unknown[] = [brand, start, end, allowedStoreIds];
  if (store !== "ALL") curDailyParams.push(store);

  const curDailySql = `
    SELECT
      day::text AS day,
      SUM(orders_count)::int AS orders_count,
      SUM(net_sales)::float8 AS net_sales,
      SUM(taxes)::float8 AS taxes,
      SUM(discounts)::float8 AS discounts,
      SUM(gross_sales)::float8 AS gross_sales,
      SUM(tips)::float8 AS tips
    FROM daily_store_metrics
    WHERE brand = $1
      AND day BETWEEN $2::date AND $3::date
      ${allowedStoreFilterSql}
      ${storeFilterSql}
    GROUP BY day
    ORDER BY day ASC
  `;

  const lyDailyParams: unknown[] = [brand, startLY, endLY, allowedStoreIds];
  if (store !== "ALL") lyDailyParams.push(store);

  const lyDailySql = `
    SELECT
      day::text AS day,
      SUM(orders_count)::int AS orders_count,
      SUM(net_sales)::float8 AS net_sales,
      SUM(taxes)::float8 AS taxes,
      SUM(discounts)::float8 AS discounts,
      SUM(gross_sales)::float8 AS gross_sales,
      SUM(tips)::float8 AS tips
    FROM daily_store_metrics
    WHERE brand = $1
      AND day BETWEEN $2::date AND $3::date
      ${allowedStoreFilterSql}
      ${storeFilterSql}
    GROUP BY day
    ORDER BY day ASC
  `;

  const [curDaily, lyDaily] = await Promise.all([
    pool.query(curDailySql, curDailyParams),
    pool.query(lyDailySql, lyDailyParams),
  ]);

  type RowLike = Record<string, unknown>;
  const sumTotals = (rows: RowLike[]): Totals => {
    const t: Totals = {
      orders_count: 0,
      net_sales: 0,
      taxes: 0,
      discounts: 0,
      gross_sales: 0,
      tips: 0,
    };
    for (const r of rows) {
      t.orders_count += Number(r.orders_count ?? 0);
      t.net_sales += Number(r.net_sales ?? 0);
      t.taxes += Number(r.taxes ?? 0);
      t.discounts += Number(r.discounts ?? 0);
      t.gross_sales += Number(r.gross_sales ?? 0);
      t.tips += Number(r.tips ?? 0);
    }
    // round cents
    t.net_sales = Math.round(t.net_sales * 100) / 100;
    t.taxes = Math.round(t.taxes * 100) / 100;
    t.discounts = Math.round(t.discounts * 100) / 100;
    t.gross_sales = Math.round(t.gross_sales * 100) / 100;
    t.tips = Math.round(t.tips * 100) / 100;
    return t;
  };

  const curTotals = sumTotals(curDaily.rows as RowLike[]);
  const lyTotals = sumTotals(lyDaily.rows as RowLike[]);

  const deltaNet = curTotals.net_sales - lyTotals.net_sales;
  const pct =
    lyTotals.net_sales === 0 ? null : (deltaNet / lyTotals.net_sales) * 100;

  res.json({
    brand,
    store,
    range: { start, end, days },
    current: { daily: curDaily.rows, totals: curTotals },
    last_year: { daily: lyDaily.rows, totals: lyTotals },
    delta: { net_sales: deltaNet, net_sales_pct: pct },
  });
}

export async function getHourlySales(req: Request, res: Response) {
  const allowedStoreIds = await resolveDunnScopedStoreIds(req, res);
  if (!allowedStoreIds) return;

  const brand = DUNN_BRAND_KEY;
  const store = String(req.query.store ?? "ALL");
  if (store !== "ALL") {
    const selectedStoreId = parseLeadingStoreIdNum(store);
    if (!selectedStoreId || !allowedStoreIds.includes(selectedStoreId)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `unauthorized store selection: ${store}`,
      });
    }
  }
  const daysRaw = parseInt(String(req.query.days ?? "7"), 10) || 7;
  const days = Math.max(1, daysRaw);

  const asOfRaw = req.query.asOf ? String(req.query.asOf) : null;
  const endDateUTC =
    asOfRaw && isYMD(asOfRaw) ? toUtcDate(asOfRaw) : new Date();
  const end = toYMD(endDateUTC);

  const startDateUTC = addDaysUTC(endDateUTC, -(days - 1));
  const start = toYMD(startDateUTC);

  const endLY = toYMD(addYearsUTC(endDateUTC, -1));
  const startLY = toYMD(addYearsUTC(startDateUTC, -1));

  const [cur, ly] = await Promise.all([
    queryHourly({ brand, store, start, end, allowedStoreIds }),
    queryHourly({
      brand,
      store,
      start: startLY,
      end: endLY,
      allowedStoreIds,
    }),
  ]);

  res.json({
    brand,
    store,
    range: { start, end, days },
    current: { hourly: cur.rows, totals: cur.totals },
    last_year: { hourly: ly.rows, totals: ly.totals },
  });
}
