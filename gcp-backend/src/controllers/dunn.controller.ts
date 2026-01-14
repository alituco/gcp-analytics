import type { Request, Response } from "express";
import { pool } from "../config/db";

export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from dunn backend!");
}

function isYMD(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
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

export async function listStores(_req: Request, res: Response) {
  const brand = "dunn_brothers";
  const { rows } = await pool.query(
    `
    SELECT DISTINCT store_name
    FROM daily_store_metrics
    WHERE brand = $1
      AND store_name IS NOT NULL
    ORDER BY store_name ASC
    `,
    [brand],
  );

  res.json({
    brand,
    stores: ["ALL", ...rows.map((r: { store_name: string }) => r.store_name)],
  });
}

export async function getDashboard(req: Request, res: Response) {
  const brand = "dunn_brothers";
  const store = String(req.query.store ?? "ALL");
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

  const storeFilterSql = store === "ALL" ? "" : " AND store_name = $4 ";

  // current daily
  const curDailyParams: unknown[] = [brand, start, end];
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
      ${storeFilterSql}
    GROUP BY day
    ORDER BY day ASC
  `;

  const lyDailyParams: unknown[] = [brand, startLY, endLY];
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
