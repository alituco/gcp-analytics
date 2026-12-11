import type { NumLike } from "@/src/lib/format/number";

export type HourlyPeriod = "DAY" | "WTD" | "PTD" | "QTD" | "YTD";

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
  range: {
    period?: HourlyPeriod;
    start: string;
    end: string;
    days: number;
    lastYearDays?: number;
  };
  current: { hourly: HourlyRow[]; totals?: Totals };
  last_year: { hourly: HourlyRow[]; totals?: Totals };
  comparison?: {
    current: HourlyRow[];
    days: number;
    storeDays: number;
    partial: boolean;
  };
};

export type HourlyStore = { id: string; name: string };
