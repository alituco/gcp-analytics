import { withBase } from "@/src/lib/api/client";

import type {
  PlumIngestionRunsResponse,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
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
): Promise<PlumIngestionRunsResponse> {
  const path = `/api/rusty/plum/ingestion-runs?limit=${encodeURIComponent(String(limit))}`;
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
