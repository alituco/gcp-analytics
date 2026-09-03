import type { MetricReliability } from "../../dataQuality/types";

export type ScorecardPeriod = "WTD" | "PTD" | "QTD" | "YTD";
export type ScorecardPeerType =
  | "system_avg"
  | "all_comp"
  | "similar_sqft"
  | "net_sales_quartile"
  | "labor_hours_quartile"
  | "cogs_quartile"
  | "invoice_quartile";
export type ScorecardStatus =
  | "above_average"
  | "average"
  | "below_average"
  | "not_comp_or_no_data"
  | "no_ly_baseline";

export type ScorecardMetricRank = {
  totalRank: number | null;
  totalCount: number;
  cohortRank: number | null;
  cohortCount: number;
};

export type FranchiseeScorecardPeriodMetric = {
  period: ScorecardPeriod;
  startDate: string;
  endDate: string;
  lyStartDate: string;
  lyEndDate: string;
  storeCompPct: number | null;
  peerAvgCompPct: number | null;
  deltaPctPoints: number | null;
  percentile: number | null;
  peerStoreCount: number;
  storeNetSales: number | null;
  storeLyNetSales: number | null;
  peerAvgNetSales: number | null;
  storeSqft: number | null;
  peerAvgSqft: number | null;
  storeLaborHours: number | null;
  peerAvgLaborHours: number | null;
  storeLaborPct: number | null;
  peerAvgLaborPct: number | null;
  compMin: number | null;
  compMedian: number | null;
  compMax: number | null;
  netSalesMin: number | null;
  netSalesMedian: number | null;
  netSalesMax: number | null;
  cogsPctMin: number | null;
  cogsPctMedian: number | null;
  cogsPctMax: number | null;
  invoicePurchasesPctMin?: number | null;
  invoicePurchasesPctMedian?: number | null;
  invoicePurchasesPctMax?: number | null;
  laborPctMin: number | null;
  laborPctMedian: number | null;
  laborPctMax: number | null;
  compRank: ScorecardMetricRank;
  netSalesRank: ScorecardMetricRank;
  invoiceSpendRank: ScorecardMetricRank;
  invoicePurchasesRank?: ScorecardMetricRank;
  storeInvoiceSpend: number | null;
  storeLyInvoiceSpend: number | null;
  peerAvgInvoiceSpend: number | null;
  storeInvoicePurchases?: number | null;
  storeLyInvoicePurchases?: number | null;
  peerAvgInvoicePurchases?: number | null;
  laborPeerStoreCount?: number;
  invoicePurchasesPeerStoreCount?: number;
  laborPeerBenchmarkAvailable?: boolean;
  invoicePurchasesPeerBenchmarkAvailable?: boolean;
  laborReliability?: MetricReliability;
  invoicePurchasesReliability?: MetricReliability;
  status: ScorecardStatus;
};

export type RustyFranchiseeScorecardResponse = {
  brand: "rusty_taco";
  asOf: string;
  selectedStoreId: number;
  selectedPeriod: ScorecardPeriod;
  periods: ScorecardPeriod[];
  store: {
    storeId: string;
    storeIdNum: number;
    storeName: string;
  };
  guestSatisfaction: {
    momosScore: number | null;
    momosScoreMin: number | null;
    momosScoreMax: number | null;
    googleReviewsAvg: number | null;
    negativeMentions: number;
    surveyResponses: number;
    reviewPeriodStart: string | null;
    reviewPeriodEnd: string | null;
  };
  cateringOffPremise: {
    cateringSalesPct: number | null;
    onlineOrdersPct: number | null;
    inStoreOrdersPct: number | null;
  };
  overview: FranchiseeScorecardPeriodMetric;
  byPeriod: FranchiseeScorecardPeriodMetric[];
};

export type StoreOption = {
  storeIdNum: number;
  label: string;
};
