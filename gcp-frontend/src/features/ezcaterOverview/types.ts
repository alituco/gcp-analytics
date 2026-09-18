export type Totals = {
  orders: number;
  payments: number;
  sales: number;
  netEarnings: number;
  cashPaid: number;
  fees: number;
  advertising: number;
  unexplained: number;
  breakdown: { label: string; amount: number }[];
};
export type Store = { id: number; store_key: string; display_name: string };
export type Overview = {
  excludedOrders?: number;
  weeks: (Totals & { week: string; through: string; partial: boolean })[];
  brand: string;
  start: string;
  end: string;
  updatedAt: string | null;
  totals: Totals;
  stores: (Store & Totals)[];
  availableStores: Store[];
};
