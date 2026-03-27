export type ScorecardPeriod = "1W" | "4W" | "PTD" | "QTD" | "YTD";
export type ScorecardStatus =
  | "above_average"
  | "average"
  | "below_average"
  | "not_comp_or_no_data"
  | "no_ly_baseline";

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
  overview: FranchiseeScorecardPeriodMetric;
  byPeriod: FranchiseeScorecardPeriodMetric[];
};

export type StoreOption = {
  storeIdNum: number;
  label: string;
};
