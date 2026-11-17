import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  DunnDailyReportSettings,
  DunnDailyReportStore,
  DunnManualSendResponse,
  DunnReportReadiness,
  DunnReportRun,
  DunnReportSettingsResponse,
} from "./types";

async function detailFromResponse(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return response.statusText;
  try {
    const parsed = JSON.parse(text) as { detail?: unknown };
    return String(parsed.detail ?? text);
  } catch {
    return text;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await accessFetch(withBase(path), {
    credentials: "include",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!response.ok) {
    throw new Error(await detailFromResponse(response));
  }
  return (await response.json()) as T;
}

export function getDunnReportSettings(): Promise<DunnReportSettingsResponse> {
  return requestJson("/api/dunn/plum/report-settings");
}

export function putDunnReportSettings(
  settings: DunnDailyReportSettings,
): Promise<DunnDailyReportSettings> {
  return requestJson("/api/dunn/plum/report-settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export function putDunnReportStoreOptions(
  stores: DunnDailyReportStore[],
): Promise<{
  ok: true;
  updatedCount: number;
  stores: DunnDailyReportStore[];
}> {
  return requestJson("/api/dunn/plum/report-store-options", {
    method: "PUT",
    body: JSON.stringify({
      stores: stores.map((store) => ({
        storeIdNum: store.storeIdNum,
        comp: store.comp,
        reportGroup: store.reportGroup,
        displayOrder: store.displayOrder,
      })),
    }),
  });
}

export function getDunnReportReadiness(input: {
  asOf: string;
  storeIds: number[];
}): Promise<DunnReportReadiness> {
  const params = new URLSearchParams({
    asOf: input.asOf,
    storeIds: input.storeIds.join(","),
  });
  return requestJson(`/api/dunn/plum/report-readiness?${params.toString()}`);
}

function downloadFilename(
  contentDisposition: string | null,
  fallback: string,
): string {
  const match =
    contentDisposition?.match(/filename\*=UTF-8''([^;]+)/i) ??
    contentDisposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ? decodeURIComponent(match[1]) : fallback;
}

export async function downloadDunnReport(input: {
  asOf: string;
  storeIds: number[];
  kind: "sales" | "traffic" | "daily-comparison" | "wtd";
}): Promise<void> {
  const path =
    input.kind === "wtd"
      ? "/api/dunn/plum/wtd-summary-pdf"
      : input.kind === "daily-comparison"
        ? "/api/dunn/plum/daily-comparison-pdf"
        : `/api/dunn/plum/daily-${input.kind}-pdf`;
  const response = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asOf: input.asOf, storeIds: input.storeIds }),
  });
  if (!response.ok) throw new Error(await detailFromResponse(response));
  const blobUrl = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = downloadFilename(
    response.headers.get("content-disposition"),
    input.kind === "wtd"
      ? `Dunn_Brothers_WTD_Summary_${input.asOf}.pdf`
      : input.kind === "daily-comparison"
        ? `Dunn_Brothers_Daily_Comparison_${input.asOf}.pdf`
        : `Dunn_Brothers_Daily_${input.kind === "sales" ? "Sales" : "Traffic"}_Report_${input.asOf}.pdf`,
  );
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(blobUrl);
}

export function sendDunnReport(input: {
  asOf: string;
  storeIds: number[];
  recipient?: string;
}): Promise<DunnManualSendResponse> {
  return requestJson("/api/dunn/plum/manual-send", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getDunnReportRuns(limit = 10): Promise<DunnReportRun[]> {
  const response = await requestJson<{ runs: DunnReportRun[] }>(
    `/api/dunn/plum/report-runs?limit=${encodeURIComponent(String(limit))}`,
  );
  return response.runs;
}
