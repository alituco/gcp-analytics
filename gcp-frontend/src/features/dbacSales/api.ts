import { accessFetch } from "@/src/lib/access/client";
import type {
  DbacFilters,
  DbacOrdersResponse,
  DbacSalesResponse,
} from "./types";
import { salesQuery } from "./utils";
import type { FiscalCalendar } from "./fiscalPeriods";

export type WorkbookExclusions = {
  year: number | "all";
  coverage: { start: string; end: string };
  total: number;
  pendingCount: number;
  resolvedCount: number;
  periods: {
    year: number;
    key: string;
    number: number;
    start: string;
    end: string;
    pendingCount: number;
    resolvedCount: number;
    orders: {
      state: "pending" | "included" | "excluded";
      stale: boolean;
      review: {
        mode: "include" | "exclude";
        reason: string;
        actor: { id: string; name: string | null; email: string | null };
        savedAt: string;
      } | null;
      id: string;
      number: string;
      customerId: string;
      customer: string;
      channel: string;
      reportingDate: string;
      workbookCutoff: string;
    }[];
  }[];
};
export function getWorkbookExclusions(
  year: number | "all",
  signal: AbortSignal,
): Promise<WorkbookExclusions> {
  return get(`/api/dbac/workbook-exclusions?year=${year}`, signal);
}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await accessFetch(path, { credentials: "include", signal });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : `Unable to load Shopify sales data (${response.status}).`,
    );
  if (!body || typeof body !== "object")
    throw new Error("The Shopify sales API returned an invalid response.");
  return body as T;
}

export function getDbacSales(
  filters: DbacFilters,
  signal: AbortSignal,
): Promise<DbacSalesResponse> {
  return get(`/api/dbac/sales?${salesQuery(filters)}`, signal);
}

export function getFiscalCalendar(
  signal: AbortSignal,
): Promise<FiscalCalendar> {
  return get("/api/dbac/fiscal-periods", signal);
}

export function getDbacOrders(
  filters: DbacFilters,
  page: number,
  signal: AbortSignal,
  query = "",
): Promise<DbacOrdersResponse> {
  const params = salesQuery(filters);
  params.set("page", String(page));
  params.set("pageSize", "50");
  if (query.trim()) params.set("q", query.trim());
  return get(`/api/dbac/orders?${params}`, signal);
}

export type MissingPriceOrder = {
  id: string;
  number: string;
  date: string;
  customer: string;
  currency: string | null;
  shipping: number | null;
  expectedToken: string;
  canResolve: boolean;
  shopifyUrl: string;
};
export function getMissingPrices(
  filters: DbacFilters,
  signal: AbortSignal,
): Promise<{ orders: MissingPriceOrder[] }> {
  return get(
    `/api/dbac/channels/missing-prices?${salesQuery(filters)}`,
    signal,
  );
}
export async function saveMissingPrice(
  order: MissingPriceOrder,
  amount: string,
  source: string,
) {
  const response = await accessFetch("/api/dbac/channels/missing-prices", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      orderId: order.id,
      expectedToken: order.expectedToken,
      amount,
      source,
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Unable to save this price. Please try again.",
    );
  if (
    body?.saved !== true ||
    body.orderId !== order.id ||
    typeof body.amount !== "string" ||
    !/^\d{1,8}\.\d{2}$/.test(body.amount)
  )
    throw new Error(
      "The save could not be confirmed. Reload this order before trying again.",
    );
  return body as { saved: true; orderId: string; amount: string };
}
