import { accessFetch } from "@/src/lib/access/client";
import { CustomerMappingError } from "./customerMappingApi";
import type {
  WorkbookOrderReviewData,
  WorkbookReviewActor,
} from "./workbookReviewApi";
import type { BusinessChannel } from "./types";

export type ShippingMode = "default" | "manual";
export type ShippingState = {
  mode: ShippingMode;
  originalInitial: number | null;
  initialAmount: number | null;
  initialDate: string;
  laterChanges: number | null;
  reportedNet: number | null;
  countedNet: number | null;
  stale: boolean;
  decision: {
    amount: string;
    source?: string | null;
    reason: string;
    actor: WorkbookReviewActor;
    savedAt: string;
  } | null;
};
export type ShippingReview = {
  order: WorkbookOrderReviewData["order"];
  expectedToken: string;
  included: boolean;
  canAdjust: boolean;
  shipping: ShippingState;
  historyHasMore?: boolean;
  history: {
    id: string;
    mode: ShippingMode;
    amount: string | null;
    reason: string;
    source: string | null;
    actor: WorkbookReviewActor;
    savedAt: string;
  }[];
};
export type ShippingInput = {
  mode: ShippingMode;
  amount: string;
  reason: string;
  source: string;
};
export type ShippingPreview = {
  expectedToken: string;
  previewToken: string;
  orderId: string;
  included: boolean;
  shipping: { before: ShippingState; after: ShippingState };
  sales: { before: number | null; after: number | null };
  impacts: {
    key: string;
    year: number;
    number: number;
    start: string;
    end: string;
    channel: BusinessChannel;
    beforeShipping: number | null;
    afterShipping: number | null;
    beforeSales: number | null;
    afterSales: number | null;
  }[];
};

async function request(path: string, signal?: AbortSignal, body?: unknown) {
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
      typeof data?.error === "string" ? data.error : "Unable to load shipping.",
      response.status,
    );
  return data;
}

export function shippingAmount(input: string): string | null {
  const value = input.trim();
  return /^\d{1,8}(\.\d{1,2})?$/.test(value) ? Number(value).toFixed(2) : null;
}
export function shippingRequest(data: ShippingReview, input: ShippingInput) {
  return {
    orderId: data.order.id,
    expectedToken: data.expectedToken,
    mode: input.mode,
    ...(input.mode === "manual"
      ? { amount: shippingAmount(input.amount) ?? input.amount.trim() }
      : {}),
    reason: input.reason.trim(),
    ...(input.source.trim() ? { source: input.source.trim() } : {}),
  };
}
export async function getShippingReview(
  orderId: string,
  signal?: AbortSignal,
): Promise<ShippingReview> {
  const data = await request(
    `order-shipping?${new URLSearchParams({ orderId })}`,
    signal,
  );
  if (
    data?.order?.id !== orderId ||
    !data.shipping ||
    !Array.isArray(data.history)
  )
    throw new Error("Shipping could not be loaded. Reload the order.");
  return data;
}
export async function previewShippingChange(
  data: ShippingReview,
  input: ShippingInput,
): Promise<ShippingPreview> {
  const preview = await request(
    "order-shipping/preview",
    undefined,
    shippingRequest(data, input),
  );
  if (
    preview?.orderId !== data.order.id ||
    preview.expectedToken !== data.expectedToken ||
    typeof preview.previewToken !== "string" ||
    !preview.shipping?.after ||
    !Array.isArray(preview.impacts)
  )
    throw new Error(
      "The shipping preview could not be confirmed. Reload the order.",
    );
  return preview;
}
export async function saveShippingChange(
  data: ShippingReview,
  input: ShippingInput,
  preview: ShippingPreview,
) {
  if (
    preview.orderId !== data.order.id ||
    preview.expectedToken !== data.expectedToken
  )
    throw new Error("Preview this shipping change before saving.");
  const result = await request("order-shipping", undefined, {
    ...shippingRequest(data, input),
    previewToken: preview.previewToken,
  });
  if (result?.saved !== true || result.orderId !== data.order.id)
    throw new Error(
      "The save could not be confirmed. Reload the order before trying again.",
    );
  return result as { saved: true; orderId: string };
}
