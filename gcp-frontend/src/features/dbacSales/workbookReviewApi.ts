import { accessFetch } from "@/src/lib/access/client";
import type { BusinessChannel } from "./types";

export type WorkbookReviewMode = "include" | "exclude" | "reopen";
export type WorkbookReviewActor = {
  id: string;
  name: string | null;
  email: string | null;
};
export type WorkbookReviewEvent = {
  id: string;
  mode: WorkbookReviewMode;
  reason: string;
  actor: WorkbookReviewActor;
  savedAt: string;
};
export type WorkbookOrderReviewData = {
  order: {
    id: string;
    number: string;
    date: string;
    customer: string;
    customerId: string | null;
    accountName: string | null;
    channel: BusinessChannel;
    currency: string | null;
    shopifyUrl: string;
    paymentStatus: string | null;
    fulfillmentStatus: string | null;
    cancelledAt: string | null;
    financialComplete: boolean;
    missingPrice: boolean;
    originalMerchandise: number | null;
    originalDiscount: number | null;
    originalNet: number | null;
    netMerchandise: number | null;
    grossSales: number | null;
    discounts: number | null;
    reversals: number | null;
    shipping: number | null;
    tax: number | null;
    currentAdjustment: number | null;
    currentSales: number | null;
    items: {
      id: string;
      title: string;
      quantity: number | null;
      gross: number | null;
      discount: number | null;
      net: number | null;
    }[];
  };
  state: "pending" | "included" | "excluded";
  stale: boolean;
  activeManualOverride?: boolean;
  defaultMode: "exclude";
  expectedToken: string;
  canInclude: boolean;
  review: {
    mode: "include" | "exclude";
    reason: string;
    actor: WorkbookReviewActor;
    savedAt: string;
  } | null;
  impacts: {
    key: string;
    year: number;
    number: number;
    start: string;
    end: string;
    current: number | null;
    include: number | null;
    exclude: 0;
    orders: number;
    currentOrders: number;
    grossSales: number | null;
    reversals: number | null;
    initialMerchandise: number | null;
  }[];
  history: WorkbookReviewEvent[];
  historyHasMore?: boolean;
};
export class WorkbookReviewError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "WorkbookReviewError";
  }
}
export async function getWorkbookOrderReview(
  orderId: string,
  signal: AbortSignal,
): Promise<WorkbookOrderReviewData> {
  const response = await accessFetch(
    `/api/dbac/channels/workbook-review?${new URLSearchParams({ orderId })}`,
    { credentials: "include", signal },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new WorkbookReviewError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to load this order.",
      response.status,
    );
  if (
    !body?.order ||
    body.order.id !== orderId ||
    !Array.isArray(body.impacts) ||
    !Array.isArray(body.history)
  )
    throw new Error("The order review could not be loaded. Please reload.");
  return body as WorkbookOrderReviewData;
}
export async function saveWorkbookOrderReview(
  data: WorkbookOrderReviewData,
  mode: WorkbookReviewMode,
  reason: string,
): Promise<{ saved: true; orderId: string }> {
  const response = await accessFetch("/api/dbac/channels/workbook-review", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      orderId: data.order.id,
      expectedToken: data.expectedToken,
      mode,
      reason: reason.trim(),
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new WorkbookReviewError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to save this review.",
      response.status,
    );
  if (body?.saved !== true || body.orderId !== data.order.id)
    throw new Error(
      "The save could not be confirmed. Reload this order before trying again.",
    );
  return body as { saved: true; orderId: string };
}
