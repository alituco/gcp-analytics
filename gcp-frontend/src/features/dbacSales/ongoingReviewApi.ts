import { accessFetch } from "@/src/lib/access/client";
import type { BusinessChannel } from "./types";
import type { WorkbookReviewActor } from "./workbookReviewApi";

export type OngoingReviewState = "pending" | "reviewed";
export type OngoingReviewMode = "dismiss" | "reopen";
export type OngoingReviewRule = "high_value_unmapped" | "category_review";
export type OngoingReviewReasonDetail = { code: string; label: string };
export type OngoingReviewDecision = {
  reason: string;
  actor: WorkbookReviewActor;
  savedAt: string;
};
export type OngoingReviewOrder = {
  id: string;
  number: string;
  date: string;
  customerId: string | null;
  customer: string;
  merchandiseValue: number | null;
  sales: number | null;
  currency: string | null;
  state: OngoingReviewState;
  rule?: OngoingReviewRule;
  why?: string;
  reasons?: string[];
  reasonDetails?: OngoingReviewReasonDetail[];
  financialComplete?: boolean;
  stale?: boolean;
  inclusionState?: "included" | "excluded";
  decision: OngoingReviewDecision | null;
};
export type OngoingReviewPeriod = {
  key: string;
  year: number;
  number: number;
  start: string;
  end: string;
  pendingCount: number;
  reviewedCount: number;
  orders: OngoingReviewOrder[];
};
export type OngoingReviewResponse = {
  startDate: string;
  endDate: string;
  pendingCount: number;
  reviewedCount: number;
  periods: OngoingReviewPeriod[];
};
export type OngoingOrderReviewData = {
  order: {
    id: string;
    number: string;
    date: string;
    customerId: string | null;
    customer: string;
    channel: BusinessChannel;
    currency: string | null;
    shopifyUrl: string;
    currentSales: number | null;
    grossSales: number | null;
    discounts: number | null;
    refunds: number | null;
    netMerchandise: number | null;
    shipping: number | null;
    currentAdjustment?: number | null;
    paymentStatus?: string | null;
    fulfillmentStatus?: string | null;
    cancelledAt?: string | null;
    financialComplete?: boolean;
    items: {
      id: string;
      title: string;
      quantity: number | null;
      gross: number | null;
      discount: number | null;
      net: number | null;
    }[];
  };
  state: OngoingReviewState;
  rule?: OngoingReviewRule;
  why?: string;
  reasons?: string[];
  reasonDetails?: OngoingReviewReasonDetail[];
  eligible: boolean;
  canMapCustomer?: boolean;
  stale?: boolean;
  reason?: string | null;
  decision: OngoingReviewDecision | null;
  expectedToken: string;
  salesInclusion?: {
    state: "included" | "excluded";
    mode: "default" | "include" | "exclude";
    decision: OngoingReviewDecision | null;
  };
  history: (OngoingReviewDecision & {
    id: string;
    mode: OngoingReviewMode;
    salesAction?: "exclude" | "restore" | null;
  })[];
  historyHasMore?: boolean;
};

export class OngoingReviewError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "OngoingReviewError";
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
    throw new OngoingReviewError(
      typeof data?.error === "string"
        ? data.error
        : "Unable to load order reviews.",
      response.status,
    );
  if (!data || typeof data !== "object")
    throw new Error("The order reviews could not be loaded. Please reload.");
  return data as T;
}

export const ongoingReviewApi = {
  list: async (signal?: AbortSignal): Promise<OngoingReviewResponse> => {
    const data = await request<OngoingReviewResponse>("ongoing-review", signal);
    if (
      !Array.isArray(data.periods) ||
      !Number.isInteger(data.pendingCount) ||
      !Number.isInteger(data.reviewedCount) ||
      data.periods.some((period) => !Array.isArray(period.orders))
    )
      throw new Error("The order reviews could not be loaded. Please reload.");
    return data;
  },
  order: async (
    orderId: string,
    signal?: AbortSignal,
  ): Promise<OngoingOrderReviewData> => {
    const data = await request<OngoingOrderReviewData>(
      `ongoing-order-review?${new URLSearchParams({ orderId })}`,
      signal,
    );
    if (
      data.order?.id !== orderId ||
      !Array.isArray(data.order.items) ||
      !Array.isArray(data.history) ||
      typeof data.expectedToken !== "string" ||
      !["pending", "reviewed"].includes(data.state)
    )
      throw new Error("This order review could not be loaded. Please reload.");
    return data;
  },
  save: async (
    data: OngoingOrderReviewData,
    mode: OngoingReviewMode,
    reason: string,
  ): Promise<{ saved: true; orderId: string; state: OngoingReviewState }> => {
    const saved = await request<{
      saved: true;
      orderId: string;
      state: OngoingReviewState;
    }>("ongoing-order-review", undefined, {
      orderId: data.order.id,
      expectedToken: data.expectedToken,
      mode,
      reason: reason.trim(),
    });
    if (
      saved.saved !== true ||
      saved.orderId !== data.order.id ||
      saved.state !== (mode === "dismiss" ? "reviewed" : "pending")
    )
      throw new Error(
        "The save could not be confirmed. Reload this order before trying again.",
      );
    return saved;
  },
};
