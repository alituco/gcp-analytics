import type { BusinessChannel } from "./types";

export const CHANNEL_LABELS: Record<BusinessChannel, string> = {
  ecomm: "E-commerce",
  wholesale: "Wholesale",
  fh_roasted: "FH Roasted",
  cpg: "CPG",
  unclassified: "Unclassified",
};
export const CHANNELS = Object.keys(CHANNEL_LABELS) as BusinessChannel[];
export const CHANNEL_COLORS: Record<BusinessChannel, string> = {
  ecomm: "#78a7ff",
  wholesale: "#cba7ff",
  fh_roasted: "#55d3c8",
  cpg: "#eacd7a",
  unclassified: "#f5a524",
};

export type ChannelAccount = {
  customerCount?: number;
  id: string;
  name: string;
  channel: BusinessChannel | null;
  requireReview: boolean;
  revision: number;
};
export type ChannelOrder = {
  requireReview?: boolean;
  customerMapping?: {
    accountId: string | null;
    channel: BusinessChannel | null;
    requireReview: boolean;
  } | null;
  orderId: string;
  orderNumber: string;
  date: string;
  customerId: string | null;
  customerName: string | null;
  company: string | null;
  shippingAddress: string | null;
  billingAddress: string | null;
  customerTags: string[];
  orderTags: string[];
  productTitles: string[];
  merchandiseValue: number | null;
  channel: BusinessChannel;
  accountId: string | null;
  accountName: string | null;
  method: string;
  reasons: string[];
  reviewNeeded: boolean;
  suggestedChannel: BusinessChannel | null;
  suggestedAccountId: string | null;
  shopifyUrl: string | null;
};
export type ChannelReviewGroup = {
  key: string;
  customerId: string | null;
  customerName: string | null;
  company: string | null;
  accountId: string | null;
  accountName: string | null;
  channel: BusinessChannel;
  reasons: string[];
  suggestedChannel: BusinessChannel | null;
  suggestedAccountId: string | null;
  orderCount: number;
  merchandiseValue: number | null;
  priority: boolean;
  orders: ChannelOrder[];
};
export type ChannelReviewResponse = {
  revision: number;
  groups: ChannelReviewGroup[];
  total: number;
};
export type ChannelLookupResponse = {
  revision: number;
  orders: ChannelOrder[];
};
export type ChannelAccountsResponse = {
  revision: number;
  accounts: ChannelAccount[];
  categories: { id: BusinessChannel; label: string }[];
};
export type ChannelAssignment = {
  target: "customer" | "order" | "account" | "acknowledge";
  customerId?: string;
  orderId?: string;
  accountId?: string;
  channel?: BusinessChannel | null;
  clear?: boolean;
  requireReview?: boolean;
  name?: string;
  reason: string;
};
export type ChannelPreview = {
  revision: number;
  token: string;
  affectedOrders: number;
  preservedOverrides: number;
  merchandiseValue: number | null;
  moves: {
    from: BusinessChannel;
    to: BusinessChannel;
    orders: number;
    value: number | null;
  }[];
};

/** Human-entered order numbers never become a database/customer identifier. */
export function orderNumberQuery(input: string): string | null {
  const value = input.trim().replace(/^#/, "");
  return /^\d+$/.test(value) ? value : null;
}

export function channelLabel(
  channel: BusinessChannel | null | undefined,
): string {
  return channel
    ? (CHANNEL_LABELS[channel] ?? "Unclassified")
    : "Account default";
}

export function reviewReason(reason: string): string {
  const labels: Record<string, string> = {
    unmapped_customer: "Customer needs an account",
    business_tags: "Business tags",
    customer_business_tags: "Business customer tags",
    order_business_tags: "Business order tags",
    wholesale_product: "Wholesale products",
    invoiced_product: "Invoiced merchandise",
    zero_priced_invoiced: "Invoice amount needs review",
    missing_invoice_amount: "Invoice amount needs review",
    conflicting_evidence: "Category signals conflict",
    conflicting_channel: "Category signals conflict",
    account_requires_review: "Account needs order-by-order review",
    high_value: "Products over $200 before discounts",
    high_value_unmapped: "Products over $200 before discounts",
    address_match: "Possible account address match",
    customer_requires_review: "Customer needs order-by-order review",
  };
  return (
    labels[reason] ??
    reason.replaceAll("_", " ").replace(/^./, (char) => char.toUpperCase())
  );
}

export type ChannelAuditEvent = {
  id: string;
  actor: string;
  actorDetails?: {
    id: string;
    name: string | null;
    email: string | null;
  };
  action: string;
  reason: string;
  createdAt: string;
  before: {
    name?: string;
    customerId?: string;
    orderId?: string;
    channel?: BusinessChannel | null;
  } | null;
  after: {
    name?: string;
    customerId?: string;
    orderId?: string;
    channel?: BusinessChannel | null;
  } | null;
};
export function auditActor(event: ChannelAuditEvent): string {
  const name = event.actorDetails?.name?.trim();
  const email = event.actorDetails?.email?.trim();
  if (name && email) return `${name} (${email})`;
  return name || email || event.actor || "Unknown account";
}
export function auditDescription(event: ChannelAuditEvent): string {
  const decision = event.after ?? event.before;
  const target =
    decision?.name ??
    (decision?.orderId
      ? `Order ID ${decision.orderId}`
      : decision?.customerId
        ? `Customer ${decision.customerId.split("/").pop()}`
        : event.action);
  if (event.action === "acknowledge")
    return `${target}: review acknowledgement`;
  if (event.before && event.after)
    return `${target}: ${channelLabel(event.before.channel)} → ${channelLabel(event.after.channel)}`;
  return `${target}: ${event.after ? channelLabel(event.after.channel) : "Assignment removed"}`;
}
