export type HotColdMeasure = "quantity" | "netSales";

export type HotColdMetric = {
  quantity: number;
  netSales: number;
};

export type HotColdAggregate = {
  hot: HotColdMetric;
  cold: HotColdMetric;
  unclassified: HotColdMetric;
  classifiedLineCount: number;
  unclassifiedLineCount: number;
  mappingCoveragePercent: number;
};

export type HotColdWeek = HotColdAggregate & {
  weekStart: string;
  weekEnd: string;
  dataThrough: string;
  isPartial: boolean;
  periodLabel?: string | null;
  weekNumber?: number | null;
};

export type HotColdPeriod = HotColdAggregate & {
  periodKey: string;
  label: string;
  fiscalYear: number;
  periodNumber: number;
  quarterNumber: number;
  startDate: string;
  endDate: string;
  dataStartDate: string;
  dataThrough: string;
  isComplete: boolean;
};

export type HotColdItem = HotColdAggregate & {
  itemId: string;
  itemName: string;
};

export type HotColdStore = HotColdAggregate & {
  storeId: string;
  storeName: string;
};

export type HotColdStoreOption = {
  storeId: string;
  storeName: string;
};

export type HotColdRefreshRun = {
  id: number;
  weekStart: string;
  weekEnd: string;
  triggerType: "scheduled" | "manual" | "backfill";
  status: "running" | "succeeded" | "failed";
  sourceDayCount: number | null;
  sourceRowCount: number | null;
  classifiedRowCount: number | null;
  unclassifiedRowCount: number | null;
  sourceMaxIngestedAt: string | null;
  requestedByUserId: number | null;
  errorCode: string | null;
  errorDetail: string | null;
  startedAt: string;
  finishedAt: string | null;
  publishedAt: string | null;
};

export type HotColdDataStatus = {
  latestPublication: {
    weekStart: string;
    weekEnd: string;
    publishedAt: string;
    dataThrough: string;
    isPartial: boolean;
  } | null;
  refreshableWeeks: Array<{
    weekStart: string;
    weekEnd: string;
    fiscalYear: number;
    periodNumber: number;
    weekNumber: number;
  }>;
  recentRuns: HotColdRefreshRun[];
  schedule: {
    weekday: string;
    time: string;
    timezone: string;
  };
};

export type HotColdRefreshResult = {
  runId: number;
  weekStart: string;
  rowCount: number;
};

export type UnclassifiedItem = {
  itemId: string;
  itemName: string;
  quantity: number;
  netSales: number;
};

export type HotColdAnalysisResponse = {
  accessCoverage?: {
    policy: "complete_store_weeks";
    partialWeeksWithheld: boolean;
  };
  generatedAt: string | null;
  sourceThrough: string | null;
  latestCompletedWeek: string | null;
  selectedWeek: HotColdWeek | null;
  priorWeek: HotColdWeek | null;
  availableWeeks: HotColdWeek[];
  weeklyTrend: HotColdWeek[];
  selectedPeriod: HotColdPeriod | null;
  priorPeriod: HotColdPeriod | null;
  availablePeriods: HotColdPeriod[];
  periods: HotColdPeriod[];
  items: HotColdItem[];
  storeBreakdown: HotColdStore[];
  stores: HotColdStoreOption[];
  unclassifiedItems: UnclassifiedItem[];
};
