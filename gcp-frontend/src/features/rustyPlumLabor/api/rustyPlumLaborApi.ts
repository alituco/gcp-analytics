import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";

import type {
  PlumDailyLaborReportResponse,
  PlumLaborTrendBatchResponse,
  PlumLaborTrendResponse,
} from "./types";

const API_NAMESPACE: Partial<Record<AnalyticsBrand, string>> = {
  rusty_taco: "rusty",
  dunn_brothers: "dunn",
};

function laborNamespace(brand: AnalyticsBrand): string {
  const namespace = API_NAMESPACE[brand];
  if (!namespace)
    throw new Error("Labor reports are unavailable for this brand.");
  return namespace;
}

export async function runPlumDailyLaborReport(
  brandKey: AnalyticsBrand,
  busiDate: string,
  storeIds?: number[],
): Promise<PlumDailyLaborReportResponse> {
  const path = `/api/${laborNamespace(brandKey)}/plum/daily-labor-report`;
  const res = await accessFetch(withBase(path), {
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

  return (await res.json()) as PlumDailyLaborReportResponse;
}

export async function getPlumLaborTrend(
  brandKey: AnalyticsBrand,
  storeId: number,
  asOf: string,
  windowDays = 180,
): Promise<PlumLaborTrendResponse> {
  const params = new URLSearchParams({
    storeId: String(storeId),
    asOf,
    windowDays: String(windowDays),
  });
  const path = `/api/${laborNamespace(brandKey)}/plum/labor-trend?${params.toString()}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as PlumLaborTrendResponse;
}

export async function getPlumLaborTrends(
  brandKey: AnalyticsBrand,
  storeIds: number[],
  asOf: string,
  windowDays = 180,
): Promise<PlumLaborTrendBatchResponse> {
  const path = `/api/${laborNamespace(brandKey)}/plum/labor-trends`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ asOf, windowDays, storeIds }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as PlumLaborTrendBatchResponse;
}

export function runRustyPlumDailyLaborReport(
  busiDate: string,
  storeIds?: number[],
) {
  return runPlumDailyLaborReport("rusty_taco", busiDate, storeIds);
}

export function getRustyPlumLaborTrend(
  storeId: number,
  asOf: string,
  windowDays = 180,
) {
  return getPlumLaborTrend("rusty_taco", storeId, asOf, windowDays);
}
