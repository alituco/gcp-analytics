export type PlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed";

export type PlumIngestionRunTrigger = "manual" | "scheduled";

export type PlumIngestionSettings = {
  brandKey: string;
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  updatedAt: string | null;
};

export type PlumIngestionSettingsPutBody = {
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
};

export type PlumIngestionRun = {
  id: number;
  triggerType: PlumIngestionRunTrigger;
  targetBusiDate: string;
  status: PlumIngestionRunStatus;
  sourceUsed: "plum_pos" | "altametrics";
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type PlumIngestionRunsResponse = {
  runs: PlumIngestionRun[];
};

export type PlumManualIngestionBody = {
  targetDate: string;
};

export type PlumManualIngestionResponse = {
  ok: true;
  run: PlumIngestionRun;
};
