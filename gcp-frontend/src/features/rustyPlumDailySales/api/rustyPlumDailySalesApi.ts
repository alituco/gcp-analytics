import { withBase } from "@/src/lib/api/client";

import type { RustyPlumDailySalesReportResponse } from "./types";

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(withBase(path), {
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
): Promise<RustyPlumDailySalesReportResponse> {
  return postJson<RustyPlumDailySalesReportResponse>(
    "/api/rusty/plum/daily-sales-report",
    { busi_date: busiDate },
  );
}

export async function downloadRustyPlumDailyFlashPdf(opts: {
  asOf: string;
  storeIds?: number[];
}): Promise<void> {
  const path = "/api/rusty/plum/daily-flash-pdf";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      asOf: opts.asOf,
      storeIds: opts.storeIds,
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
    `Rusty_Taco_Daily_Flash_Plumbased_${opts.asOf}.pdf`,
  );
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}
