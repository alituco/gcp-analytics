export type PlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed";

export type PlumIngestionRunTrigger = "manual" | "scheduled";
export type PlumIngestionRunTriggerWithDryRun =
  | PlumIngestionRunTrigger
  | "dry_run";

export type PlumIngestionSettings = {
  brandKey: string;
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

export type PlumIngestionRunsResponse = {
  runs: PlumIngestionRun[];
  invoiceRuns?: PlumInvoiceIngestionRun[];
};

export type PlumManualIngestionBody = {
  targetDate: string;
};

export type PlumManualIngestionResponse = {
  ok: true;
  run: PlumIngestionRun;
};
