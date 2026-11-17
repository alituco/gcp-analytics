import { accessFetch } from "@/src/lib/access/client";
import type {
  ChannelAccountsResponse,
  ChannelAuditEvent,
  ChannelAssignment,
  ChannelLookupResponse,
  ChannelPreview,
  ChannelReviewResponse,
} from "./channelMapping";
async function request<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await accessFetch(`/api/dbac/channels/${path}`, {
    credentials: "include",
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok)
    throw new Error(data?.error || "Unable to load category mappings.");
  return data;
}
export const channelApi = {
  accounts: (signal?: AbortSignal) =>
    request<ChannelAccountsResponse>("accounts", undefined, signal),
  review: (page: number, q: string, signal?: AbortSignal) =>
    request<ChannelReviewResponse>(
      `review?${new URLSearchParams({ page: String(page), pageSize: "20", q })}`,
      undefined,
      signal,
    ),
  lookup: (q: string, signal?: AbortSignal) =>
    request<ChannelLookupResponse>(
      `lookup?${new URLSearchParams({ q, kind: "number" })}`,
      undefined,
      signal,
    ),
  preview: (assignment: ChannelAssignment) =>
    request<ChannelPreview>("preview", assignment),
  save: (assignment: ChannelAssignment, preview: ChannelPreview) =>
    request<{ revision: number; decision?: unknown }>("assignments", {
      ...assignment,
      expectedRevision: preview.revision,
      previewToken: preview.token,
    }),
  audit: (signal?: AbortSignal, customerId?: string) =>
    request<{ events: ChannelAuditEvent[] }>(
      `audit${customerId ? `?${new URLSearchParams({ customerId })}` : ""}`,
      undefined,
      signal,
    ),
};
