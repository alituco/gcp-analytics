import type { ChannelAccount, ChannelAssignment } from "./channelMapping";
import type { BusinessChannel } from "./types";
import type {
  CustomerOrderMode,
  CustomerOrderReviewData,
  MappedCustomer,
} from "./customerMappingApi";

export function customerAssignment(
  customer: MappedCustomer,
  account: ChannelAccount | null,
  channel: BusinessChannel | "",
  requireReview: boolean,
  reason: string,
): ChannelAssignment {
  return {
    target: "customer",
    customerId: customer.id,
    ...(account
      ? { accountId: account.id, channel: null }
      : { channel: channel || null }),
    requireReview,
    reason: reason.trim(),
  };
}
export function removeCustomerAssignment(
  customer: MappedCustomer,
  reason: string,
): ChannelAssignment {
  return {
    target: "customer",
    customerId: customer.id,
    clear: true,
    reason: reason.trim(),
  };
}
export function newCompanyAssignment(
  name: string,
  channel: BusinessChannel,
  reason: string,
): ChannelAssignment {
  return {
    target: "account",
    name: name.trim(),
    channel,
    requireReview: false,
    reason: reason.trim(),
  };
}
export function customerOrderImpact(
  period: CustomerOrderReviewData["impacts"][number],
  mode: CustomerOrderMode,
) {
  const sales =
    mode === "include"
      ? period.include
      : mode === "exclude"
        ? period.exclude
        : period.default;
  const orders =
    mode === "include"
      ? period.orders
      : mode === "exclude"
        ? 0
        : period.defaultOrders;
  return {
    sales,
    delta:
      sales === null || period.current === null
        ? null
        : (Math.round(sales * 100) - Math.round(period.current * 100)) / 100,
    orderDelta: orders - period.currentOrders,
  };
}
