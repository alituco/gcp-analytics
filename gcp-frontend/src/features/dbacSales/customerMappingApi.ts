import { accessFetch } from "@/src/lib/access/client";
import type { BusinessChannel } from "./types";
import type {
  WorkbookOrderReviewData,
  WorkbookReviewActor,
} from "./workbookReviewApi";

export type MappedCustomer = {
  id: string;
  name: string;
  email: string | null;
  company: string | null;
  accountId: string | null;
  accountName: string | null;
  channel: BusinessChannel | null;
  requireReview: boolean;
  orderCount: number;
  lastOrderDate: string | null;
  mapping: {
    accountId: string | null;
    channel: BusinessChannel | null;
    requireReview: boolean;
  } | null;
};
export type CustomerOrder = {
  id: string;
  number: string;
  date: string;
  channel: BusinessChannel;
  currency: string | null;
  recordedSales: number | null;
  countedSales: number | null;
  state: "included" | "excluded" | "pending";
  reviewSource: "order" | "workbook" | "default";
  reason: string | null;
  actor: WorkbookReviewActor | null;
  savedAt: string | null;
  shopifyUrl: string;
};
type Pagination = {
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};
export type CustomerListResponse = Pagination & { customers: MappedCustomer[] };
export type CustomerOrdersResponse = Pagination & {
  customer: MappedCustomer;
  orders: CustomerOrder[];
};
export type CustomerOrderMode = "include" | "exclude" | "default";
export type CustomerOrderReviewData = Omit<
  WorkbookOrderReviewData,
  "state" | "defaultMode" | "history" | "impacts"
> & {
  state: "included" | "excluded";
  mode: CustomerOrderMode;
  defaultMode: "include" | "exclude";
  defaultReason: "automatic" | "workbook_exclusion";
  decision: {
    mode: "include" | "exclude";
    reason: string;
    actor: WorkbookReviewActor;
    savedAt: string;
  } | null;
  impacts: (WorkbookOrderReviewData["impacts"][number] & {
    default: number | null;
    defaultOrders: number;
  })[];
  history: {
    id: string;
    mode: CustomerOrderMode;
    reason: string;
    actor: WorkbookReviewActor;
    savedAt: string;
  }[];
};
export class CustomerMappingError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "CustomerMappingError";
  }
}
async function request<T>(
  path: string,
  signal?: AbortSignal,
  body?: unknown,
): Promise<T> {
  const response = await accessFetch(`/api/dbac/channels/${path}`, {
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
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new CustomerMappingError(
      typeof data?.error === "string"
        ? data.error
        : "Unable to load customer data.",
      response.status,
    );
  if (!data || typeof data !== "object")
    throw new Error("The customer API returned an invalid response.");
  return data as T;
}
export const customerMappingApi = {
  customers: (
    q: string,
    page: number,
    signal?: AbortSignal,
    filter: "unmapped" | "mapped" | "all" = "unmapped",
    accountId?: string,
  ) =>
    request<CustomerListResponse>(
      `customers?${new URLSearchParams({ q: q.trim(), page: String(page), pageSize: "20", filter, ...(accountId ? { accountId } : {}) })}`,
      signal,
    ),
  orders: (customerId: string, page: number, signal?: AbortSignal) =>
    request<CustomerOrdersResponse>(
      `customer-orders?${new URLSearchParams({ customerId, page: String(page), pageSize: "20" })}`,
      signal,
    ),
  review: (orderId: string, signal?: AbortSignal) =>
    request<CustomerOrderReviewData>(
      `customer-order-review?${new URLSearchParams({ orderId })}`,
      signal,
    ),
  saveReview: async (
    data: CustomerOrderReviewData,
    mode: CustomerOrderMode,
    reason: string,
  ) => {
    const result = await request<{ saved: true; orderId: string }>(
      "customer-order-review",
      undefined,
      {
        orderId: data.order.id,
        expectedToken: data.expectedToken,
        mode,
        reason: reason.trim(),
      },
    );
    if (result.saved !== true || result.orderId !== data.order.id)
      throw new Error(
        "The save could not be confirmed. Reload this order before trying again.",
      );
    return result;
  },
};
