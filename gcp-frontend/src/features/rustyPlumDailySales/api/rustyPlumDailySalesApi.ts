import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import type { RustySystemScope } from "@/src/lib/api/rusty";

import type {
  RustyPlumCompStoresPutBody,
  RustyPlumCompStoresResponse,
  RustyPlumDailySalesReportResponse,
  RustyPlumManualSendResponse,
  RustyPlumReportRun,
  RustyPlumRunsResponse,
  RustyPlumSettings,
  RustyPlumSettingsPutBody,
} from "./types";

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as T;
}

function resolveDownloadFilename(
  contentDisposition: string | null,
  fallbackName: string,
) {
  if (!contentDisposition) return fallbackName;
  const match =
    contentDisposition.match(/filename\*=UTF-8''([^;]+)/i) ??
    contentDisposition.match(/filename="?([^";]+)"?/i);
  if (!match?.[1]) return fallbackName;
  return decodeURIComponent(match[1]);
}

export async function runRustyPlumDailySalesReport(
  busiDate: string,
  storeIds?: number[],
): Promise<RustyPlumDailySalesReportResponse> {
  return postJson<RustyPlumDailySalesReportResponse>(
    "/api/rusty/plum/daily-sales-report",
    { busi_date: busiDate, storeIds },
  );
}

export async function downloadRustyPlumDailyFlashPdf(opts: {
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
}): Promise<void> {
  const path = "/api/rusty/plum/daily-flash-pdf";
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      asOf: opts.asOf,
      storeIds: opts.storeIds,
      systemScope: opts.systemScope,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = resolveDownloadFilename(
    res.headers.get("content-disposition"),
    `Rusty_Taco_Daily_Sales_Report_${opts.asOf}.pdf`,
  );
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}

export async function downloadRustyPlumDailyTrafficPdf(opts: {
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
}): Promise<void> {
  const path = "/api/rusty/plum/daily-traffic-pdf";
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      asOf: opts.asOf,
      storeIds: opts.storeIds,
      systemScope: opts.systemScope,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = resolveDownloadFilename(
    res.headers.get("content-disposition"),
    `Rusty_Taco_Daily_Traffic_Report_${opts.asOf}.pdf`,
  );
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}

export async function getRustyPlumSettings(): Promise<RustyPlumSettings> {
  const path = "/api/rusty/plum/settings";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as RustyPlumSettings;
}

export async function putRustyPlumSettings(
  body: RustyPlumSettingsPutBody,
): Promise<RustyPlumSettings> {
  const path = "/api/rusty/plum/settings";
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`PUT ${path} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as RustyPlumSettings;
}

export async function sendRustyPlumManualReport(opts: {
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
  recipient?: string;
}): Promise<RustyPlumManualSendResponse> {
  return postJson<RustyPlumManualSendResponse>("/api/rusty/plum/manual-send", {
    asOf: opts.asOf,
    storeIds: opts.storeIds,
    systemScope: opts.systemScope,
    recipient: opts.recipient,
  });
}

export async function getRustyPlumRuns(
  limit = 10,
): Promise<RustyPlumReportRun[]> {
  const path = `/api/rusty/plum/runs?limit=${encodeURIComponent(String(limit))}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} → ${res.status}: ${text || res.statusText}`);
  }
  const payload = (await res.json()) as RustyPlumRunsResponse;
  return Array.isArray(payload.runs) ? payload.runs : [];
}

export async function putRustyPlumStoreComp(
  body: RustyPlumCompStoresPutBody,
): Promise<RustyPlumCompStoresResponse> {
  const path = "/api/rusty/plum/store-comp";
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`PUT ${path} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as RustyPlumCompStoresResponse;
}
