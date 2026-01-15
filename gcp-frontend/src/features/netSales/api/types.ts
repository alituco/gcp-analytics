import type { NumLike } from "@/src/lib/format/number";

export type StoresResponse = { brand: string; stores: string[] };

export type DailyRow = {
  day: string; // YYYY-MM-DD
  orders_count: NumLike;
  net_sales: NumLike;
  taxes: NumLike;
  discounts: NumLike;
  gross_sales: NumLike;
  tips: NumLike;
};

export type Totals = Omit<DailyRow, "day">;

export type DashboardResponse = {
  brand: string;
  store: string;
  range: { start: string; end: string; days: number };
  current: { daily: DailyRow[]; totals: Totals };
  last_year: { daily: DailyRow[]; totals: Totals };
  delta: { net_sales: NumLike; net_sales_pct: NumLike | null };
};

export type DunnStore = { id: string; name: string };
