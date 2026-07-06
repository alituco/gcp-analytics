import { withBase } from "@/src/lib/api/client";

import type {
  PlumIngestionRunsResponse,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumIngestionRunTriggerWithDryRun,
  PlumManualIngestionBody,
  PlumManualIngestionResponse,
} from "./types";

async function readError(res: Response, method: string, path: string) {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} → ${res.status}: ${text || res.statusText}`,
  );
}

export async function getPlumIngestionSettings(): Promise<PlumIngestionSettings> {
  const path = "/api/rusty/plum/ingestion-settings";
  const res = await fetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as PlumIngestionSettings;
}

export async function putPlumIngestionSettings(
  body: PlumIngestionSettingsPutBody,
): Promise<PlumIngestionSettings> {
  const path = "/api/rusty/plum/ingestion-settings";
  const res = await fetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    await readError(res, "PUT", path);
  }
  return (await res.json()) as PlumIngestionSettings;
}

export async function getPlumIngestionRuns(
  limit = 10,
  opts: { triggerType?: PlumIngestionRunTriggerWithDryRun } = {},
): Promise<PlumIngestionRunsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
  });
  if (opts.triggerType) {
    params.set("triggerType", opts.triggerType);
  }
  const path = `/api/rusty/plum/ingestion-runs?${params.toString()}`;
  const res = await fetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as PlumIngestionRunsResponse;
}

export async function triggerManualIngestion(
  body: PlumManualIngestionBody,
): Promise<PlumManualIngestionResponse> {
  const path = "/api/rusty/plum/manual-ingestion";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as PlumManualIngestionResponse;
}

export async function resolvePlumIngestionSalesAnomaly(
  anomalyId: number,
): Promise<PlumIngestionSalesAnomaly> {
  const path = `/api/rusty/plum/ingestion-sales-anomalies/${anomalyId}/resolve`;
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as PlumIngestionSalesAnomaly;
}
