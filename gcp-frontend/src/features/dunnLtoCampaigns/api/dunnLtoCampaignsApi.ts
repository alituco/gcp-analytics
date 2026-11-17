import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  ArchiveDunnLtoCampaignBody,
  CreateDunnLtoCampaignBody,
  DiscoverDunnLtoMatchesBody,
  DunnLtoCampaignDetail,
  DunnLtoCampaignSummary,
  DunnLtoDiscoveryMatch,
  DunnLtoPreflightResult,
  DunnLtoReadiness,
  PreflightDunnLtoCampaignBody,
  PublishDunnLtoCampaignBody,
  SaveDunnLtoDraftBody,
} from "./types";

const ADMIN_PATH = "/api/dunn/admin/lto-campaigns";
const READINESS_PATH = "/api/dunn/export/lto-daily-frequency/readiness";

export class DunnLtoCampaignApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DunnLtoCampaignApiError";
  }
}

async function readErrorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return response.statusText;
  try {
    const body = JSON.parse(text) as { detail?: unknown; error?: unknown };
    if (typeof body.detail === "string" && body.detail.trim()) {
      return body.detail.trim();
    }
    if (typeof body.error === "string" && body.error.trim()) {
      return body.error.trim();
    }
  } catch {
    // Preserve a non-JSON upstream response.
  }
  return text;
}

async function requestJson<T>(
  path: string,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
): Promise<T> {
  const response = await accessFetch(withBase(path), {
    method,
    credentials: "include",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new DunnLtoCampaignApiError(
      `${method} ${path} → ${response.status}: ${detail}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}

function campaignPath(key: string): string {
  return `${ADMIN_PATH}/${encodeURIComponent(key)}`;
}

function unwrapCampaign(
  payload: DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail },
): DunnLtoCampaignDetail {
  return "campaign" in payload ? payload.campaign : payload;
}

export async function listDunnLtoCampaigns(): Promise<
  DunnLtoCampaignSummary[]
> {
  const payload = await requestJson<
    DunnLtoCampaignSummary[] | { campaigns: DunnLtoCampaignSummary[] }
  >(ADMIN_PATH);
  return Array.isArray(payload) ? payload : payload.campaigns;
}

export async function getDunnLtoReadiness(): Promise<DunnLtoReadiness> {
  return requestJson<DunnLtoReadiness>(READINESS_PATH);
}

export async function createDunnLtoCampaign(
  body: CreateDunnLtoCampaignBody,
): Promise<DunnLtoCampaignDetail> {
  return unwrapCampaign(
    await requestJson<
      DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail }
    >(ADMIN_PATH, "POST", body),
  );
}

export async function getDunnLtoCampaign(
  key: string,
): Promise<DunnLtoCampaignDetail> {
  return unwrapCampaign(
    await requestJson<
      DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail }
    >(campaignPath(key)),
  );
}

export async function saveDunnLtoCampaignDraft(
  key: string,
  body: SaveDunnLtoDraftBody,
): Promise<DunnLtoCampaignDetail> {
  return unwrapCampaign(
    await requestJson<
      DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail }
    >(`${campaignPath(key)}/draft`, "PUT", body),
  );
}

export async function discoverDunnLtoMatches(
  key: string,
  body: DiscoverDunnLtoMatchesBody,
): Promise<DunnLtoDiscoveryMatch[]> {
  const payload = await requestJson<
    | DunnLtoDiscoveryMatch[]
    | { matches: DunnLtoDiscoveryMatch[] }
    | { discovery: { matches: DunnLtoDiscoveryMatch[] } }
  >(`${campaignPath(key)}/discover`, "POST", body);
  if (Array.isArray(payload)) return payload;
  return "discovery" in payload ? payload.discovery.matches : payload.matches;
}

export async function preflightDunnLtoCampaign(
  key: string,
  body: PreflightDunnLtoCampaignBody,
): Promise<DunnLtoPreflightResult> {
  const payload = await requestJson<
    DunnLtoPreflightResult | { preflight: DunnLtoPreflightResult }
  >(`${campaignPath(key)}/preflight`, "POST", body);
  return "preflight" in payload ? payload.preflight : payload;
}

export async function publishDunnLtoCampaign(
  key: string,
  body: PublishDunnLtoCampaignBody,
): Promise<DunnLtoCampaignDetail> {
  return unwrapCampaign(
    await requestJson<
      DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail }
    >(`${campaignPath(key)}/publish`, "POST", body),
  );
}

export async function archiveDunnLtoCampaign(
  key: string,
  body: ArchiveDunnLtoCampaignBody,
): Promise<DunnLtoCampaignDetail> {
  return unwrapCampaign(
    await requestJson<
      DunnLtoCampaignDetail | { campaign: DunnLtoCampaignDetail }
    >(`${campaignPath(key)}/archive`, "POST", body),
  );
}
