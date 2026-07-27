import { withBase } from "@/src/lib/api/client";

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
  brand: "rusty_taco";
  asOf: string;
  activeWindowDays: number;
  stores: DailySalesTrafficExportStore[];
};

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
  startDate: string;
  endDate: string;
  storeIds: number[];
  columns: DailySalesTrafficColumn[];
}): Promise<void> {
  const path = "/api/rusty/export/daily-sales-traffic";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(opts),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  await downloadCsvResponse(
    res,
    `Rusty_Taco_Daily_Sales_Traffic_${opts.startDate}_to_${opts.endDate}.csv`,
  );
}

export async function downloadDunnLtoDailyFrequencyCsv(opts: {
  startDate: string;
  endDate: string;
}): Promise<void> {
  const path = "/api/dunn/export/lto-daily-frequency";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(opts),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST ${path} → ${res.status}: ${text || res.statusText}`);
  }

  await downloadCsvResponse(
    res,
    `Dunn_Brothers_LTO_Daily_Frequency_${opts.startDate}_to_${opts.endDate}.csv`,
  );
}

export async function fetchDailySalesTrafficExportStores(
  asOf: string,
): Promise<DailySalesTrafficExportStoresResponse> {
  const params = new URLSearchParams({ asOf });
  const path = `/api/rusty/export/daily-sales-traffic/stores?${params.toString()}`;
  const res = await fetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} → ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as DailySalesTrafficExportStoresResponse;
}
