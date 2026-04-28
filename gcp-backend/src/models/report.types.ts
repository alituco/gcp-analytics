/**
 * Types for the Daily Sales Flash PDF report.
 */

/** A single day's metric data for one entity (store, corporate, franchise, or total). */
export interface DaySales {
  /** Net sales dollars for sales reports, or transaction count for traffic reports. */
  sales: number;
  /** YoY % change vs the same day last year. Null when LY baseline is zero/missing. */
  vsLY: number | null;
}

/** One row in Section 2 (per-store detail) */
export interface StoreFlashRow {
  storeId: string;
  storeIdNum: number;
  comp: boolean;
  storeName?: string;
  franchiseeName?: string;
  storeDisplayLabel?: string;
  label: string; // "Corporate" or "Franchise"
  /** One entry per day of the week (Mon→Sun). Null = no data yet (future day) */
  days: (DaySales | null)[];
  wtd: DaySales;
  ptd: DaySales;
  qtd: DaySales;
  ytd: DaySales;
}

/** One row in Section 1 (summary: Corporate / Franchise / Total) */
export interface SummaryFlashRow {
  label: "Corporate" | "Franchise" | "Total";
  days: (DaySales | null)[];
  wtd: DaySales;
  ptd: DaySales;
  qtd: DaySales;
  ytd: DaySales;
}

export interface DailyFlashRateStat {
  average: number | null;
  min: number | null;
  max: number | null;
  storeCount: number;
}

export interface DailyFlashRateFooter {
  asOf: string;
  royalty: DailyFlashRateStat;
  adFund: DailyFlashRateStat;
}

export interface DailyFlashObligationRow {
  label: "Royalty" | "Ad Fund";
  days: (number | null)[];
  wtd: number;
}

/** Full data payload that feeds the PDF template */
export interface DailyFlashReportData {
  /** Title date used in header, e.g. "Week of 01/19/2026" */
  weekLabel: string;
  /** The "as of" date (YYYY-MM-DD) */
  asOf: string;
  /** Day labels for column headers, e.g. ["Mon 1/19", "Tue 1/20", ...] */
  dayHeaders: string[];
  /** Full date strings for column sub-headers, e.g. ["1/19/2026", ...] */
  dayDates: string[];
  /** Section 1: Corporate / Franchise / Total summary rows */
  summary: SummaryFlashRow[];
  /** Section 1b: Comp-only summary rows */
  compSummary: SummaryFlashRow[];
  /** Section 2: Per-store detail rows */
  stores: StoreFlashRow[];
  /** Corporate store ID for reference */
  corporateStoreId: number;
  /** Bottom section rows showing calculated royalty/ad-fund dollar obligations */
  obligationRows?: DailyFlashObligationRow[];
  /** Optional report footer showing royalty / ad fund rates from Postgres tables */
  rateFooter?: DailyFlashRateFooter | null;
}
