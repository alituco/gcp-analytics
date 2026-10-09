import type { BusinessChannel, DbacFilters } from "./types";
import { salesQuery } from "./utils";

export type PricingMode =
  | "default"
  | "keep_discount"
  | "restore_discount"
  | "manual_amount";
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
  const response = await fetch(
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
export async function saveOrderPricing(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
  source: string,
) {
  const response = await fetch("/api/dbac/channels/order-pricing", {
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
