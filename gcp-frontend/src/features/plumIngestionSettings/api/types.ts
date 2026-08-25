export type PlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "partial"
  | "failed";

export type PlumIngestionBrandKey = "rusty_taco" | "dunn_brothers";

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
  sourceUsed: "plum_pos" | "altametrics";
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
    source: "plum_pos" | "altametrics";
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
  source: "plum_pos" | "altametrics";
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

export type PlumIngestionRunsResponse = {
  runs: PlumIngestionRun[];
  invoiceRuns?: PlumInvoiceIngestionRun[];
  salesAnomalies?: PlumIngestionSalesAnomaly[];
  laborSummaries?: DunnLaborIngestionSummary[];
};

export type PlumManualIngestionBody = {
  brandKey?: PlumIngestionBrandKey;
  targetDate: string;
};

export type PlumManualIngestionResponse = {
  ok: true;
  run: PlumIngestionRun;
};
