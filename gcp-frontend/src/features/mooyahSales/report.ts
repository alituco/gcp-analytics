export type SalesGrain = "daily" | "weekly" | "hourly";
type StoreDay = { storeId: number; date: string };
type Amounts = { netCents: number; checks: number };
type DailyAmounts = Amounts & { grossCents: number; taxCents: number | null };
export type SalesReport = {
  history: {
    start: string;
    end: string;
    expected: number;
    reported: number;
    netCents: number | null;
    checks: number | null;
    priorNetCents: number | null;
  }[];
  date: string;
  start: string;
  end: string;
  stores: {
    id: number;
    storeKey: string;
    name: string;
    franchisees?: { id: string; name: string }[];
    corporate?: boolean;
    comp?: boolean;
  }[];
  expected: StoreDay[];
  days: (StoreDay & DailyAmounts)[];
  /** Eligible 52-week pairs, including short closures, keyed by current date. */
  dailyComparisons?: (StoreDay &
    Amounts & { priorNetCents: number; priorChecks: number })[];
  hourly: (StoreDay & Amounts & { hour: number })[];
  comparison: {
    start: string;
    end: string;
    expected: StoreDay[];
    days: (StoreDay & DailyAmounts)[];
  } | null;
};
