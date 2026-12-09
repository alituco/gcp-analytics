export type PlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "partial"
  | "failed";

export const PLUM_BRAND_LABELS = {
  rusty_taco: "Rusty Taco",
  dunn_brothers: "Dunn Brothers",
  mooyah: "MOOYAH",
} as const;

export type PlumIngestionBrandKey = keyof typeof PLUM_BRAND_LABELS;

export type PlumIngestionRunTrigger = "manual" | "scheduled";
export type PlumIngestionRunTriggerWithDryRun =
  | PlumIngestionRunTrigger
  | "dry_run";

export type PlumIngestionSettings = {
  brandKey: PlumIngestionBrandKey;
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  dryRunEnabled: boolean;
  dryRunTimesLocal: string[];
  primaryIngestionTimeLocal: string;
  refreshIngestionTimeLocal: string;
  alertRecipients: string[];
  updatedAt: string | null;
};

export type PlumIngestionSettingsPutBody = {
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  dryRunEnabled: boolean;
  dryRunTimesLocal: string[];
  primaryIngestionTimeLocal: string;
  refreshIngestionTimeLocal: string;
  alertRecipients: string[];
};

export type PlumIngestionRun = {
  id: number;
  triggerType: PlumIngestionRunTriggerWithDryRun;
  targetBusiDate: string;
  status: PlumIngestionRunStatus;
  sourceUsed: "plum_pos" | "altametrics" | "toast_pos" | "mixed";
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  failedRows: Array<{
    storeKey: string;
    reason: string;
  }>;
  upsertedRows: Array<{
    storeId: number;
    storeKey: string;
    businessDate: string;
    transCount: number;
    netSales: string;
    grossSales: string;
    tax: string;
    noData: boolean;
    source: "plum_pos" | "altametrics" | "toast_pos";
  }>;
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type DunnLaborIngestionSummary = {
  businessDate: string;
  dailyRows: number;
  storesWithData: number;
  storesNoData: number;
  hourlyRows: number;
  hourlyStores: number;
  laborHours: string;
  laborCost: string;
  noDataStores: string[];
  lastScrapedAt: string | null;
};

export type PlumInvoiceIngestionRun = {
  id: number;
  triggerType: "manual" | "scheduled" | "backfill";
  targetStartDate: string;
  targetEndDate: string;
  status: PlumIngestionRunStatus;
  sourceUsed: "plum_pos" | "altametrics";
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  failedRows: Array<{
    ssPK: number | null;
    storeKey: string;
    reason: string;
    statusCode: number | null;
    hostUsed: string | null;
    detail: string | null;
  }>;
  upsertedRows: Array<{
    ssPK: number;
    storeKey: string;
    invoices: number;
    items: number;
    suppliers: number;
    hostUsed: string | null;
  }>;
  errorText: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type PlumIngestionSalesAnomaly = {
  id: number;
  brandKey: string;
  runId: number | null;
  storeId: number;
  storeKey: string;
  storeName: string;
  businessDate: string;
  anomalyType: "closed_store_sales";
  source: "plum_pos" | "altametrics" | "toast_pos";
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  noData: boolean;
  message: string;
  status: "open" | "reviewed" | "resolved" | "ignored";
  detectedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};

export type DunnMappingCandidate = { itemId: string; buttonName: string };

export type DunnReviewCandidate = DunnMappingCandidate & {
  quantity: number | null;
  netSalesCents: number | null;
};
export type DunnMappingReview = {
  businessDate: string;
  quantity: number;
  netSalesCents: number;
  candidates: DunnReviewCandidate[];
  hasMore: boolean;
};

export type DunnItemMappingRun = {
  runId: number;
  businessDate: string;
  status: "running" | "complete" | "failed";
  error: string | null;
  mappedCount: number;
  reviewCount: number;
  waitingCount: number;
  items: {
    code: string;
    name: string;
    status: "mapped" | "review" | "waiting";
    candidates: DunnMappingCandidate[];
  }[];
};

export type PlumIngestionRunsResponse = {
  itemMappingRuns?: DunnItemMappingRun[];
  runs: PlumIngestionRun[];
  invoiceRuns?: PlumInvoiceIngestionRun[];
  salesAnomalies?: PlumIngestionSalesAnomaly[];
  laborSummaries?: DunnLaborIngestionSummary[];
  sourceSteps?: PosIngestionRunStep[];
};

export type PosIngestionRunStep = {
  id: number;
  run_id: number;
  business_date: string;
  source_system: "plum_pos" | "altametrics" | "toast_pos";
  metric_type: "sales" | "labor";
  status: "pending" | "running" | "succeeded" | "skipped" | "failed";
  rows_attempted: number;
  rows_upserted: number;
  rows_failed: number;
  started_at: string | null;
  finished_at: string | null;
  error_text: string | null;
  metadata: Record<string, unknown>;
};

export type PosStoreSourceRoute = {
  store_id: number;
  store_key: string;
  store_name: string;
  source_system: "plum_pos" | "toast_pos";
  effective_start_date: string | null;
  effective_end_date: string | null;
  source_enabled: boolean;
  toast_enabled: boolean;
  timezone: string | null;
  latest_successful_fetch_at: string | null;
  latest_business_date: string | null;
  latest_complete_for_daily_sales: boolean | null;
  latest_missing_metrics: string[] | null;
};

export type PosStoreSourceRoutingResponse = {
  routes: PosStoreSourceRoute[];
};

export type PlumManualIngestionBody = {
  brandKey?: PlumIngestionBrandKey;
  targetDate: string;
};

export type PlumManualIngestionResponse = {
  ok: true;
  run: PlumIngestionRun;
};

export function plumIngestionBrands(
  capabilities: readonly string[],
): PlumIngestionBrandKey[] {
  const brands: PlumIngestionBrandKey[] = [];
  if (capabilities.includes("rusty.plum.admin")) brands.push("rusty_taco");
  if (capabilities.includes("dunn.plum.admin")) brands.push("dunn_brothers");
  if (capabilities.includes("mooyah.plum.admin")) brands.push("mooyah");
  return brands;
}
