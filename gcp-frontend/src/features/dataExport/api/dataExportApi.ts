import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

export type DataExportBrand = "rusty_taco" | "dunn_brothers";

export type DailySalesTrafficColumn =
  | "business_date"
  | "store_number"
  | "store_name"
  | "franchisee_name"
  | "daily_sales"
  | "daily_traffic";

export type DailySalesTrafficExportStore = {
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  franchiseeName: string;
  comp: boolean;
  hasRecentData: boolean;
};

export type DailySalesTrafficExportStoresResponse = {
  brand: DataExportBrand;
  asOf: string;
  activeWindowDays: number;
  stores: DailySalesTrafficExportStore[];
};

export type DunnLtoReadinessResponse = {
  evaluatedDate: string;
  isComplete: boolean;
  latestCompleteDate: string | null;
  evaluatedAt: string;
};

export type DunnLtoCampaign = string;

export type DunnLtoExportCampaign = {
  key: string;
  label: string;
  description: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  workbookItemCount: number;
  approvedItemCount: number;
  approvedPairCount: number;
  pendingItemCount: number;
};

async function responseError(
  res: Response,
  method: "GET" | "POST",
  path: string,
): Promise<Error> {
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      const payload = JSON.parse(text) as { detail?: unknown };
      if (typeof payload.detail === "string" && payload.detail.trim()) {
        return new Error(payload.detail);
      }
    } catch {
      // The response was not JSON; use its plain-text body below.
    }
  }
  return new Error(
    `${method} ${path} → ${res.status}: ${text || res.statusText}`,
  );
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

async function downloadCsvResponse(
  res: Response,
  fallbackName: string,
): Promise<void> {
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = resolveDownloadFilename(
    res.headers.get("content-disposition"),
    fallbackName,
  );
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}

export async function downloadDailySalesTrafficCsv(opts: {
  brand: DataExportBrand;
  startDate: string;
  endDate: string;
  storeIds: number[];
  columns: DailySalesTrafficColumn[];
}): Promise<void> {
  const brandPath = opts.brand === "dunn_brothers" ? "dunn" : "rusty";
  const path = `/api/${brandPath}/export/daily-sales-traffic`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      startDate: opts.startDate,
      endDate: opts.endDate,
      storeIds: opts.storeIds,
      columns: opts.columns,
    }),
  });

  if (!res.ok) {
    throw await responseError(res, "POST", path);
  }

  await downloadCsvResponse(
    res,
    `${opts.brand === "dunn_brothers" ? "Dunn_Brothers" : "Rusty_Taco"}_Daily_Sales_Traffic_${opts.startDate}_to_${opts.endDate}.csv`,
  );
}

export async function downloadDunnLtoDailyFrequencyCsv(opts: {
  campaign: DunnLtoCampaign;
  startDate: string;
  endDate: string;
}): Promise<void> {
  const path = "/api/dunn/export/lto-daily-frequency";
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(opts),
  });

  if (!res.ok) {
    throw await responseError(res, "POST", path);
  }

  await downloadCsvResponse(
    res,
    `Dunn_Brothers_${opts.campaign}_LTO_Daily_Frequency_${opts.startDate}_to_${opts.endDate}.csv`,
  );
}

export async function fetchDunnLtoCampaigns(): Promise<
  DunnLtoExportCampaign[]
> {
  const path = "/api/dunn/export/lto-campaigns";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    throw await responseError(res, "GET", path);
  }

  const payload = (await res.json()) as
    | DunnLtoExportCampaign[]
    | { campaigns: DunnLtoExportCampaign[] };
  return Array.isArray(payload) ? payload : payload.campaigns;
}

export async function fetchDunnLtoReadiness(): Promise<DunnLtoReadinessResponse> {
  const path = "/api/dunn/export/lto-daily-frequency/readiness";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    throw await responseError(res, "GET", path);
  }

  return (await res.json()) as DunnLtoReadinessResponse;
}

export async function fetchDailySalesTrafficExportStores(
  brand: DataExportBrand,
  asOf: string,
): Promise<DailySalesTrafficExportStoresResponse> {
  const params = new URLSearchParams({ asOf });
  const brandPath = brand === "dunn_brothers" ? "dunn" : "rusty";
  const path = `/api/${brandPath}/export/daily-sales-traffic/stores?${params.toString()}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    throw await responseError(res, "GET", path);
  }

  return (await res.json()) as DailySalesTrafficExportStoresResponse;
}
