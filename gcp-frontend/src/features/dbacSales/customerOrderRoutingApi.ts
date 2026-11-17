import { accessFetch } from "@/src/lib/access/client";
import type { BusinessChannel } from "./types";
import type { CustomerOrderReviewData } from "./customerMappingApi";
import { CustomerMappingError } from "./customerMappingApi";
import type { OngoingOrderReviewData } from "./ongoingReviewApi";

export type OrderRoutingMode = "customer" | "channel" | "exclude";
export type OrderRoutingChannel = Exclude<BusinessChannel, "unclassified">;
export type OrderRoutingScenario = {
  channel: BusinessChannel;
  included: boolean;
  sales: number | null;
  impacts: {
    key: string;
    year: number;
    number: number;
    start: string;
    end: string;
    channels: {
      channel: BusinessChannel;
      before: number | null;
      after: number | null;
      beforeOrders: number;
      afterOrders: number;
    }[];
    totalBefore: number | null;
    totalAfter: number | null;
  }[];
};
export type CustomerOrderRoutingData = Omit<
  CustomerOrderReviewData,
  "history"
> & {
  routing: {
    mode: OrderRoutingMode;
    channel: BusinessChannel | null;
    inherited: {
      channel: BusinessChannel;
      accountName: string | null;
      customerName: string | null;
      customerMapping: boolean;
      method: string;
    };
    scenarios: Record<
      "customer" | "exclude" | OrderRoutingChannel,
      OrderRoutingScenario
    > & { restore?: OrderRoutingScenario };
  };
  history: (Omit<CustomerOrderReviewData["history"][number], "mode"> & {
    mode: CustomerOrderReviewData["mode"] | OrderRoutingMode | "restore";
    channel?: BusinessChannel | null;
  })[];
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
      typeof data?.error === "string"
        ? data.error
        : "Unable to load this order.",
      response.status,
    );
  return data;
}

export async function getCustomerOrderRouting(
  orderId: string,
  signal?: AbortSignal,
): Promise<CustomerOrderRoutingData> {
  const data = await request(
    `customer-order-routing?${new URLSearchParams({ orderId })}`,
    signal,
  );
  if (
    data?.order?.id !== orderId ||
    !data.routing?.scenarios ||
    !Array.isArray(data.history)
  )
    throw new Error("The order could not be loaded. Please reload.");
  return data as CustomerOrderRoutingData;
}

export async function saveCustomerOrderRouting(
  data: CustomerOrderRoutingData,
  mode: OrderRoutingMode,
  channel: OrderRoutingChannel,
  reason: string,
) {
  const result = await request("customer-order-routing", undefined, {
    orderId: data.order.id,
    expectedToken: data.expectedToken,
    mode,
    ...(mode === "channel" ? { channel } : {}),
    reason: reason.trim(),
  });
  if (result?.saved !== true || result.orderId !== data.order.id)
    throw new Error(
      "The save could not be confirmed. Reload this order before trying again.",
    );
  return result as { saved: true; orderId: string };
}

export async function excludeAndReviewOrder(
  preview: CustomerOrderRoutingData,
  review: OngoingOrderReviewData,
  reason: string,
) {
  return saveReviewInclusion("exclude", preview, review, reason);
}

export async function restoreAndReopenOrder(
  preview: CustomerOrderRoutingData,
  review: OngoingOrderReviewData,
  reason: string,
) {
  return saveReviewInclusion("restore", preview, review, reason);
}

async function saveReviewInclusion(
  mode: "exclude" | "restore",
  preview: CustomerOrderRoutingData,
  review: OngoingOrderReviewData,
  reason: string,
) {
  if (preview.order.id !== review.order.id)
    throw new Error("Reload this order before changing its inclusion.");
  const result = await request("customer-order-routing", undefined, {
    orderId: review.order.id,
    expectedToken: preview.expectedToken,
    reviewExpectedToken: review.expectedToken,
    mode,
    reason: reason.trim(),
  });
  if (
    result?.saved !== true ||
    result.orderId !== review.order.id ||
    result.reviewed !== (mode === "exclude")
  )
    throw new Error(
      `The ${mode === "exclude" ? "exclusion" : "restoration"} could not be confirmed. Reload this order before trying again.`,
    );
  return result as { saved: true; orderId: string; reviewed: boolean };
}
