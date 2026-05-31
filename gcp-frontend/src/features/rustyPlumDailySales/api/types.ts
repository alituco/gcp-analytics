export type RustyPlumDailySalesStoreRow = {
  ssPK: string | number;
  store_id: string;
  org?: string;
  busiDate?: string;
  status_code?: string | number;
  host_used?: string;
  action_used?: string;
  url_used?: string;
  net_sales?: string | number | null;
  gross_sales?: string | number | null;
  net_sales_source_field?: string;
};

export interface RustyPlumDailySalesReportResponse {
  busiDate: string;
  stores: RustyPlumDailySalesStoreRow[];
  generatedAt: string;
  reportType?: string;
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  rawCookiesText?: string;
}

export type RustyPlumStoreMode = "include" | "exclude";
export type RustyPlumScheduleFrequency = "daily" | "weekly" | "monthly";

export type RustyPlumSettings = {
  brandKey: string;
  reportKey: string;
  storeMode: RustyPlumStoreMode;
  selectedStoreIds: number[];
  recipients: string[];
  schedule: {
    enabled: boolean;
    frequency: RustyPlumScheduleFrequency;
    dayOfWeek: number | null;
    dayOfMonth: number | null;
    timeLocal: string;
    timezone: string;
    manualSendEnabled: boolean;
  };
  emailTemplate: {
    subject: string;
    body: string;
  };
  updatedAt: string | null;
};

export type RustyPlumSettingsPutBody = {
  storeMode: RustyPlumStoreMode;
  selectedStoreIds: number[];
  recipients: string[];
  schedule: {
    enabled: boolean;
    frequency: RustyPlumScheduleFrequency;
    dayOfWeek: number | null;
    dayOfMonth: number | null;
    timeLocal: string;
    timezone: string;
    manualSendEnabled: boolean;
  };
  emailTemplate: {
    subject: string;
    body: string;
  };
};

export type RustyPlumManualSendResponse = {
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filename: string;
  filenames?: string[];
  providerMessageId: string | null;
};

export type RustyPlumRunStatus = "queued" | "running" | "succeeded" | "failed";

export type RustyPlumReportRun = {
  id: number;
  triggerType: "manual" | "scheduled";
  asOfDate: string;
  status: RustyPlumRunStatus;
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RustyPlumRunsResponse = {
  runs: RustyPlumReportRun[];
};

export type RustyPlumCompStore = {
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  comp: boolean;
};

export type RustyPlumCompStoresPutBody = {
  stores: Array<{
    storeIdNum: number;
    comp: boolean;
  }>;
};

export type RustyPlumCompStoresResponse = {
  ok: true;
  updatedCount: number;
  stores: RustyPlumCompStore[];
};
