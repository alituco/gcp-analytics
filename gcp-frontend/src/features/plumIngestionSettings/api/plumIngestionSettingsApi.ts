import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  DunnMappingCandidate,
  DunnMappingReview,
  PlumIngestionRunsResponse,
  PlumIngestionBrandKey,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumIngestionRunTriggerWithDryRun,
  PlumManualIngestionBody,
  PlumManualIngestionResponse,
  PosStoreSourceRoutingResponse,
} from "./types";

async function readError(res: Response, method: string, path: string) {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} → ${res.status}: ${text || res.statusText}`,
  );
}

export async function getPlumIngestionSettings(
  brandKey: PlumIngestionBrandKey = "rusty_taco",
): Promise<PlumIngestionSettings> {
  const path = `/api/rusty/plum/ingestion-settings?brandKey=${brandKey}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as PlumIngestionSettings;
}

export function putPlumIngestionSettings(
  body: PlumIngestionSettingsPutBody,
): Promise<PlumIngestionSettings>;
export function putPlumIngestionSettings(
  brandKey: PlumIngestionBrandKey,
  body: PlumIngestionSettingsPutBody,
): Promise<PlumIngestionSettings>;
export async function putPlumIngestionSettings(
  brandOrBody: PlumIngestionBrandKey | PlumIngestionSettingsPutBody,
  maybeBody?: PlumIngestionSettingsPutBody,
): Promise<PlumIngestionSettings> {
  const brandKey = typeof brandOrBody === "string" ? brandOrBody : "rusty_taco";
  const body = typeof brandOrBody === "string" ? maybeBody : brandOrBody;
  if (!body) throw new Error("ingestion settings body is required");
  const path = `/api/rusty/plum/ingestion-settings?brandKey=${brandKey}`;
  const res = await accessFetch(withBase(path), {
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
  opts: {
    brandKey?: PlumIngestionBrandKey;
    triggerType?: PlumIngestionRunTriggerWithDryRun;
  } = {},
): Promise<PlumIngestionRunsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    brandKey: opts.brandKey ?? "rusty_taco",
  });
  if (opts.triggerType) {
    params.set("triggerType", opts.triggerType);
  }
  const path = `/api/rusty/plum/ingestion-runs?${params.toString()}`;
  const res = await accessFetch(withBase(path), {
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
  const res = await accessFetch(withBase(path), {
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

export async function triggerManualDryIngestion(
  targetDate: string,
): Promise<PlumManualIngestionResponse> {
  const path = "/api/rusty/plum/manual-dry-ingestion";
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetDate }),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as PlumManualIngestionResponse;
}

export async function getRustyPosSourceRouting(): Promise<PosStoreSourceRoutingResponse> {
  const path = "/api/rusty/plum/source-routing";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as PosStoreSourceRoutingResponse;
}

export async function resolvePlumIngestionSalesAnomaly(
  anomalyId: number,
  brandKey: PlumIngestionBrandKey = "rusty_taco",
): Promise<PlumIngestionSalesAnomaly> {
  const path = `/api/rusty/plum/ingestion-sales-anomalies/${anomalyId}/resolve?brandKey=${brandKey}`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as PlumIngestionSalesAnomaly;
}

export async function getDunnItemMappingReview(
  runId: number,
  code: string,
  query: string,
  signal: AbortSignal,
): Promise<DunnMappingReview> {
  const params = new URLSearchParams({ code, q: query });
  const res = await accessFetch(
    withBase(`/api/dunn/plum/item-mappings/${runId}/review?${params}`),
    {
      credentials: "include",
      signal,
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || "Could not load Plum items.");
  }
  return res.json();
}

export async function reviewDunnItemMapping(
  runId: number,
  code: string,
  candidates: DunnMappingCandidate[],
) {
  const res = await accessFetch(
    withBase(`/api/dunn/plum/item-mappings/${runId}/review`),
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        candidates: candidates.map(({ itemId, buttonName }) => ({
          itemId,
          buttonName,
        })),
      }),
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || "Could not save this mapping.");
  }
}
