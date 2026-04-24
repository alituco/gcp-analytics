import type { NumLike } from "@/src/lib/format/number";

export type StoresResponse = { brand: string; stores: string[] };

export type HourlyRow = {
  hour: number | string;
  net_sales?: NumLike;
  orders_count?: NumLike;
};

export type Totals = {
  orders_count?: NumLike;
  net_sales?: NumLike;
};

export type DashboardResponse = {
  brand: string;
  store: string;
  range: { start: string; end: string; days: number };
  current: { hourly: HourlyRow[]; totals?: Totals };
  last_year: { hourly: HourlyRow[]; totals?: Totals };
};

export type DunnStore = { id: string; name: string };
