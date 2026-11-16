import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  AiCopilotFilters,
  AiCopilotQueryResponse,
  AiCopilotSessionDetail,
  AiCopilotSessionSummary,
} from "./types";

type JsonObj = Record<string, unknown>;

const DIRECT_BACKEND_BASE =
  process.env.NODE_ENV !== "production"
    ? (
        process.env.NEXT_PUBLIC_API_BASE_URL ||
        process.env.NEXT_PUBLIC_BACKEND_ORIGIN ||
        ""
      ).replace(/\/+$/, "")
    : "";

function copilotUrl(path: string): string {
  return DIRECT_BACKEND_BASE ? `${DIRECT_BACKEND_BASE}${path}` : withBase(path);
}

async function readError(res: Response, method: string, path: string) {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} → ${res.status}: ${text || res.statusText}`,
  );
}

async function getJson<T>(path: string): Promise<T> {
  const res = await accessFetch(copilotUrl(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) await readError(res, "GET", path);
  return (await res.json()) as T;
}

async function postJson<T>(path: string, body: JsonObj): Promise<T> {
  const res = await accessFetch(copilotUrl(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) await readError(res, "POST", path);
  return (await res.json()) as T;
}

async function patchJson<T>(path: string, body: JsonObj): Promise<T> {
  const res = await accessFetch(copilotUrl(path), {
    method: "PATCH",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) await readError(res, "PATCH", path);
  return (await res.json()) as T;
}

export async function queryAiCopilot(input: {
  question: string;
  filters: AiCopilotFilters;
  sessionId?: number;
  forceAgentic?: boolean;
}): Promise<AiCopilotQueryResponse> {
  return postJson<AiCopilotQueryResponse>("/api/rusty/copilot/query", {
    question: input.question,
    filters: input.filters,
    sessionId: input.sessionId,
    forceAgentic: input.forceAgentic,
  });
}

export async function listAiCopilotSessions(
  limit = 30,
): Promise<AiCopilotSessionSummary[]> {
  const payload = await getJson<{ sessions: AiCopilotSessionSummary[] }>(
    `/api/rusty/copilot/sessions?limit=${encodeURIComponent(String(limit))}`,
  );
  return Array.isArray(payload.sessions) ? payload.sessions : [];
}

export async function getAiCopilotSession(
  sessionId: number,
): Promise<AiCopilotSessionDetail> {
  return getJson<AiCopilotSessionDetail>(
    `/api/rusty/copilot/sessions/${encodeURIComponent(String(sessionId))}`,
  );
}

export async function updateAiCopilotSession(
  sessionId: number,
  input: { title?: string; isShared?: boolean },
): Promise<AiCopilotSessionSummary> {
  return patchJson<AiCopilotSessionSummary>(
    `/api/rusty/copilot/sessions/${encodeURIComponent(String(sessionId))}`,
    input,
  );
}

export async function getAiCopilotScopedStores(input?: {
  storeIds?: number[];
}): Promise<{ brand: string; storeIds: number[] }> {
  const csv =
    input?.storeIds && input.storeIds.length > 0
      ? input.storeIds.join(",")
      : "";
  const path = csv
    ? `/api/rusty/copilot/scoped-stores?storeIds=${encodeURIComponent(csv)}`
    : "/api/rusty/copilot/scoped-stores";
  return getJson<{ brand: string; storeIds: number[] }>(path);
}
