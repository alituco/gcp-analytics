import { accessFetch } from "@/src/lib/access/client";
import type { BusinessChannel, DbacFilters } from "./types";
import { salesQuery } from "./utils";

export type PricingMode =
  | "default"
  | "keep_discount"
  | "restore_discount"
  | "manual_amount";
export type PricingReviewScope = "all" | "missing" | "reversed";
export type PricingActor = {
  id: string;
  name: string | null;
  email: string | null;
};
export type PricingHistoryDecision = {
  mode: PricingMode | "unavailable";
  amount?: string | null;
  currency?: string | null;
};
export type PricingHistoryEntry = {
  id: string;
  actor: PricingActor;
  savedAt: string;
  source: string;
  before: PricingHistoryDecision;
  after: PricingHistoryDecision;
};
export type PricingAdjustmentReversalEvent = {
  date: string;
  amount: number;
  action: string;
  reason: string | null;
  quantity: number | null;
  title: string | null;
  saleId: string | null;
};
export type PricingOrder = {
  id: string;
  number: string;
  date: string;
  customer: string;
  customerId?: string | null;
  accountName?: string | null;
  channel: BusinessChannel;
  currency: string | null;
  shopifyUrl: string;
  expectedToken: string;
  financialComplete: boolean;
  missingPrice: boolean;
  needsOriginalPrice: boolean;
  pricingStale: boolean;
  hasChanges: boolean;
  canEdit: boolean;
  defaultMode: Exclude<PricingMode, "default">;
  activeMode: PricingMode;
  savedSource: string | null;
  pricingSavedBy?: PricingActor | null;
  pricingSavedAt?: string | null;
  pricingHistory?: PricingHistoryEntry[];
  pricingHistoryHasMore?: boolean;
  originalMerchandise: number | null;
  originalDiscount: number | null;
  originalNet: number | null;
  netMerchandise: number | null;
  shipping: number | null;
  tax: number | null;
  grossSales: number | null;
  discounts: number | null;
  reversals: number | null;
  currentAdjustment: number | null;
  invoiceAdjustmentAdded?: number | null;
  invoiceAdjustmentReversed?: number | null;
  invoiceAdjustmentReversalEvents?: PricingAdjustmentReversalEvent[] | null;
  cancelledAt?: string | null;
  paymentStatus?: string | null;
  fulfillmentStatus?: string | null;
  currentSales: number | null;
  options: Record<Exclude<PricingMode, "manual_amount">, number | null>;
  manualAmount: string | null;
  manualAppliesInPeriod: boolean;
  manualDate: string | null;
  items: {
    id: string;
    title: string;
    quantity: number | null;
    gross: number | null;
    discount: number | null;
    net: number | null;
  }[];
  impactDates: {
    date: string;
    channel: string;
    current: number | null;
    default: number | null;
    keep_discount: number | null;
    restore_discount: number | null;
  }[];
};
export type OrderPricingResponse = {
  filters: DbacFilters;
  periodSales: number | null;
  channelSales: Record<string, number | null>;
  orders: PricingOrder[];
};
export type PricingOrderSummary = Pick<
  PricingOrder,
  | "id"
  | "number"
  | "date"
  | "customer"
  | "customerId"
  | "accountName"
  | "channel"
  | "currency"
  | "financialComplete"
  | "missingPrice"
  | "needsOriginalPrice"
  | "pricingStale"
  | "activeMode"
  | "defaultMode"
  | "currentSales"
  | "invoiceAdjustmentAdded"
  | "invoiceAdjustmentReversed"
>;
export type OrderPricingListResponse = Omit<OrderPricingResponse, "orders"> & {
  orders: PricingOrderSummary[];
};
export class PricingError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "PricingError";
  }
}
export async function getOrderPricing(
  filters: DbacFilters,
  signal: AbortSignal,
): Promise<OrderPricingResponse> {
  const response = await accessFetch(
    `/api/dbac/channels/order-pricing?${salesQuery(filters)}`,
    { credentials: "include", signal },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new PricingError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to load order prices.",
      response.status,
    );
  if (!body || !Array.isArray(body.orders))
    throw new Error("Unable to read the order prices. Please reload.");
  return body as OrderPricingResponse;
}

export async function getOrderPricingList(
  filters: DbacFilters,
  signal: AbortSignal,
  initial?: {
    scope: PricingReviewScope;
    channel: BusinessChannel | "all";
    orderId?: string;
  },
): Promise<OrderPricingListResponse & { initialOrder?: PricingOrder }> {
  const params = salesQuery(filters);
  if (initial) {
    params.set("prefetch", "true");
    params.set("reviewScope", initial.scope);
    params.set("reviewChannel", initial.channel);
    if (initial.orderId) params.set("focusOrderId", initial.orderId);
  }
  const response = await accessFetch(
    `/api/dbac/channels/order-pricing-list?${params}`,
    { credentials: "include", signal },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new PricingError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to load order prices.",
      response.status,
    );
  if (!body || !Array.isArray(body.orders))
    throw new Error("Unable to read the order prices. Please reload.");
  if (
    body.initialOrder &&
    (!Array.isArray(body.initialOrder.items) ||
      typeof body.initialOrder.expectedToken !== "string" ||
      !body.orders.some(
        (order: PricingOrderSummary) => order.id === body.initialOrder.id,
      ))
  )
    throw new Error("Unable to read this order's receipt. Please reload.");
  return body as OrderPricingListResponse & { initialOrder?: PricingOrder };
}

export async function getOrderPricingOrder(
  filters: DbacFilters,
  orderId: string,
  signal: AbortSignal,
): Promise<PricingOrder> {
  const params = salesQuery(filters);
  params.set("orderId", orderId);
  const response = await accessFetch(
    `/api/dbac/channels/order-pricing-order?${params}`,
    { credentials: "include", signal },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new PricingError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to load this order's receipt.",
      response.status,
    );
  if (
    body?.order?.id !== orderId ||
    !Array.isArray(body.order.items) ||
    typeof body.order.expectedToken !== "string"
  )
    throw new Error("Unable to read this order's receipt. Please reload.");
  return body.order as PricingOrder;
}
export async function saveOrderPricing(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
  source: string,
) {
  const response = await accessFetch("/api/dbac/channels/order-pricing", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      orderId: order.id,
      expectedToken: order.expectedToken,
      mode,
      ...(mode === "manual_amount" ? { amount: amount.trim() } : {}),
      source: source.trim(),
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new PricingError(
      typeof body?.error === "string"
        ? body.error
        : "Unable to save this order. Please try again.",
      response.status,
    );
  if (body?.saved !== true || body.orderId !== order.id)
    throw new Error(
      "The save could not be confirmed. Reload this order before trying again.",
    );
  return body as { saved: true; orderId: string };
}
