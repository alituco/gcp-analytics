export type DunnReportGroup = "corporate" | "zone_1" | "zone_2";
export type DunnReportScheduleFrequency = "daily" | "weekly" | "monthly";

export type DunnDailyReportSettings = {
  brandKey: string;
  reportKey: string;
  storeMode: "include";
  selectedStoreIds: number[];
  recipients: string[];
  schedule: {
    enabled: boolean;
    frequency: DunnReportScheduleFrequency;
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

export type DunnDailyReportStore = {
  storeId: number;
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  isActive: boolean;
  comp: boolean;
  reportGroup: DunnReportGroup | null;
  displayOrder: number | null;
  lastBusinessDate: string | null;
};

export type DunnReportSettingsResponse = {
  settings: DunnDailyReportSettings;
  stores: DunnDailyReportStore[];
};

export type DunnReportReadiness = {
  asOf: string;
  ready: boolean;
  expectedStoreCount: number;
  expectedStoreDays: number;
  presentStoreDays: number;
  missingStoreDays: Array<{
    storeIdNum: number;
    displayName: string;
    businessDate: string;
  }>;
  unassignedStoreIds: number[];
};

export type DunnReportRun = {
  id: number;
  triggerType: "manual" | "scheduled";
  asOfDate: string;
  status: "queued" | "running" | "succeeded" | "failed";
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type DunnManualSendResponse = {
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filenames: string[];
  providerMessageId: string | null;
};
