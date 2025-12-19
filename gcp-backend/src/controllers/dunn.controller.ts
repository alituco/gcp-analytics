import type { Request, Response } from "express";
import { pool } from "../config/db"; 

type DailyRow = {
  day: string; // YYYY-MM-DD
  orders_count: number;
  net_sales: number;
  taxes: number;
  discounts: number;
  gross_sales: number;
  tips: number;
};

function num(v: any): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, delta: number): Date {
  const x = new Date(d);
  x.setUTCDate(x.getUTCDate() + delta);
  return x;
}

function addYears(d: Date, delta: number): Date {
  const x = new Date(d);
  x.setUTCFullYear(x.getUTCFullYear() + delta);
  return x;
}

function totals(rows: DailyRow[]) {
  return rows.reduce(
    (a, r) => {
      a.orders_count += r.orders_count;
      a.net_sales += r.net_sales;
      a.taxes += r.taxes;
      a.discounts += r.discounts;
      a.gross_sales += r.gross_sales;
      a.tips += r.tips;
      return a;
    },
    { orders_count: 0, net_sales: 0, taxes: 0, discounts: 0, gross_sales: 0, tips: 0 }
  );
}

async function fetchDailyRange(params: {
  brand: string;
  storeName: string | null; // null => all stores
  startDay: string; // YYYY-MM-DD
  endDay: string;   // YYYY-MM-DD
}): Promise<DailyRow[]> {
  const { rows } = await pool.query(
    `
    SELECT
      day::text AS day,
      SUM(orders_count)::int AS orders_count,
      SUM(net_sales)   AS net_sales,
      SUM(taxes)       AS taxes,
      SUM(discounts)   AS discounts,
      SUM(gross_sales) AS gross_sales,
      SUM(tips)        AS tips
    FROM daily_store_metrics
    WHERE brand = $1
      AND day BETWEEN $2::date AND $3::date
      AND ($4::text IS NULL OR store_name = $4)
    GROUP BY day
    ORDER BY day;
    `,
    [params.brand, params.startDay, params.endDay, params.storeName]
  );

  return rows.map((r: any) => ({
    day: String(r.day),
    orders_count: Number(r.orders_count ?? 0),
    net_sales: num(r.net_sales),
    taxes: num(r.taxes),
    discounts: num(r.discounts),
    gross_sales: num(r.gross_sales),
    tips: num(r.tips),
  }));
}





export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from dunn backend!");
}

export async function listStores(_req: Request, res: Response) {
  try {
    const brand = "dunn_brothers";

    const { rows } = await pool.query(
      `
      SELECT DISTINCT store_name
      FROM daily_store_metrics
      WHERE brand = $1
      ORDER BY store_name;
      `,
      [brand]
    );

    const stores = rows.map((r: any) => String(r.store_name));

    res.status(200).json({ brand, stores: ["ALL", ...stores] });
  } catch (e: any) {
    console.error(e);
    res.status(500).json({ error: "Failed to load stores" });
  }
}

export async function dashboard(req: Request, res: Response) {
  try {
    const brand = "dunn_brothers";

    const storeParam = typeof req.query.store === "string" ? req.query.store.trim() : "ALL";
    const daysParam = typeof req.query.days === "string" ? Number(req.query.days) : 7;

    const days = Number.isFinite(daysParam) ? Math.min(Math.max(daysParam, 1), 31) : 7;
    const storeName = storeParam.toUpperCase() === "ALL" ? null : storeParam;

    const end = new Date();
    const start = addDays(end, -(days - 1));

    const lyStart = addYears(start, -1);
    const lyEnd = addYears(end, -1);

    const [curDaily, lyDaily] = await Promise.all([
      fetchDailyRange({ brand, storeName, startDay: isoDate(start), endDay: isoDate(end) }),
      fetchDailyRange({ brand, storeName, startDay: isoDate(lyStart), endDay: isoDate(lyEnd) }),
    ]);

    const curTotals = totals(curDaily);
    const lyTotals = totals(lyDaily);

    const deltaNet = curTotals.net_sales - lyTotals.net_sales;
    const pctNet = lyTotals.net_sales === 0 ? null : (deltaNet / lyTotals.net_sales) * 100;

    res.status(200).json({
      brand,
      store: storeName ?? "ALL",
      range: { start: isoDate(start), end: isoDate(end), days },
      current: { daily: curDaily, totals: curTotals },
      last_year: { daily: lyDaily, totals: lyTotals },
      delta: { net_sales: deltaNet, net_sales_pct: pctNet },
    });
  } catch (e: any) {
    console.error(e);
    res.status(500).json({ error: "Failed to load dashboard" });
  }
}
