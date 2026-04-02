import { withBase } from "@/src/lib/api/client";

import type {
  RustyPlumDailyLaborReportResponse,
  RustyPlumLaborTrendResponse,
} from "./types";

export async function runRustyPlumDailyLaborReport(
  busiDate: string,
  storeIds?: number[],
): Promise<RustyPlumDailyLaborReportResponse> {
  const path = "/api/rusty/plum/daily-labor-report";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ busi_date: busiDate, storeIds }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as RustyPlumDailyLaborReportResponse;
}

export async function getRustyPlumLaborTrend(
  storeId: number,
  asOf: string,
  windowDays = 180,
): Promise<RustyPlumLaborTrendResponse> {
  const params = new URLSearchParams({
    storeId: String(storeId),
    asOf,
    windowDays: String(windowDays),
  });
  const path = `/api/rusty/plum/labor-trend?${params.toString()}`;
  const res = await fetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as RustyPlumLaborTrendResponse;
}
