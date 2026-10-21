import { createHash } from "node:crypto";
import { REVIEWED_WORKBOOK_COVERAGE } from "../dbacSales/workbookExclusions";
import type { DbacBusinessChannel as Channel } from "../dbacSales/types";
export type { Channel };
export const LABELS: Record<Channel, string> = {
  ecomm: "E-commerce",
  wholesale: "Wholesale",
  fh_roasted: "FH Roasted",
  cpg: "CPG",
  unclassified: "Unclassified",
};
export const BUSINESS_TAGS = [
  "cpg",
  "wholesale",
  "wholesale order",
  "dbac",
  "eri",
  "franchisee",
  "sodexo",
];
export type Account = {
  id: string;
  name: string;
  channel: Channel;
  requireReview: boolean;
  revision: number;
  source?: string;
};
export type Binding = {
  customerId: string;
  accountId: string | null;
  channel: Channel | null;
  requireReview: boolean;
  acceptedSignals: string[];
  source?: string;
};
export type Override = {
  orderId: string;
  accountId: string | null;
  channel: Channel;
};
export type Address = {
  address1?: string;
  address2?: string;
  zip?: string;
  city?: string;
  provinceCode?: string;
  countryCodeV2?: string;
  company?: string;
};
export type Evidence = {
  orderId: string;
  orderNumber: string;
  date: string;
  customerId: string | null;
  identityPresent: boolean;
  customerName: string | null;
  company: string | null;
  shipping: Address | null;
  billing: Address | null;
  customerTags: string[];
  orderTags: string[];
  productTitles: string[];
  merchandiseValue: number | null;
  netMerchandise: number | null;
  identityUpdated: string | null;
  financialUpdated: string | null;
};
export type State = {
  revision: number;
  accounts: Map<string, Account>;
  bindings: Map<string, Binding>;
  overrides: Map<string, Override>;
  resolutions: Map<string, string>;
  addressAccounts: Map<string, Set<string>>;
};
export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function addressKey(a: Address | null): string | null {
  if (!a?.address1?.trim() || !a.zip?.trim() || !a.countryCodeV2) return null;
  const normalize = (value: string) =>
    value
      .toUpperCase()
      .replace(/[^A-Z0-9 ]/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  const aliases: Record<string, string> = {
    STREET: "ST",
    AVENUE: "AVE",
    ROAD: "RD",
    DRIVE: "DR",
    BOULEVARD: "BLVD",
    LANE: "LN",
    COURT: "CT",
    HIGHWAY: "HWY",
    NORTH: "N",
    SOUTH: "S",
    EAST: "E",
    WEST: "W",
    PARKWAY: "PKWY",
  };
  const street = normalize(a.address1)
    .split(" ")
    .map((w) => aliases[w] || w)
    .join(" ");
  const zip = normalize(a.zip).replaceAll(" ", "");
  return [
    a.countryCodeV2,
    a.countryCodeV2 === "US" ? zip.slice(0, 5) : zip,
    street,
    normalize(a.address2 || ""),
  ].join("|");
}
export function tagConflict(e: Evidence): boolean {
  const tags = new Set(
    [...e.customerTags, ...e.orderTags].map((t) => t.trim().toLowerCase()),
  );
  return (
    tags.has("cpg") && (tags.has("wholesale") || tags.has("wholesale order"))
  );
}
export function tagSuggestion(e: Evidence): Channel | null {
  const c = new Set(e.customerTags.map((t) => t.toLowerCase()));
  const o = new Set(e.orderTags.map((t) => t.toLowerCase()));
  const cpg = c.has("cpg") || o.has("cpg");
  const wholesale =
    (c.has("dbac") && c.has("eri") && c.has("wholesale")) ||
    o.has("wholesale order");
  if (cpg && wholesale) return null;
  return cpg ? "cpg" : wholesale ? "wholesale" : null;
}
export function signal(e: Evidence): string {
  return fingerprint({
    customerTags: [...e.customerTags].sort(),
    orderTags: [...e.orderTags].sort(),
    suggested: tagSuggestion(e),
  });
}
export function classify(e: Evidence, s: State) {
  const binding = e.customerId ? s.bindings.get(e.customerId) : undefined;
  const override = s.overrides.get(e.orderId);
  const accountId = override
    ? override.accountId
    : (binding?.accountId ?? null);
  const account = accountId ? s.accounts.get(accountId) : undefined;
  const candidateAccounts = new Set<string>();
  let ambiguousAddress = false;
  for (const a of [e.shipping, e.billing]) {
    const k = addressKey(a),
      matches = k ? s.addressAccounts.get(k) : undefined;
    if (matches && matches.size > 1) ambiguousAddress = true;
    for (const id of matches || []) candidateAccounts.add(id);
  }
  const suggestedAccountId =
    !ambiguousAddress && candidateAccounts.size === 1
      ? [...candidateAccounts][0]
      : null;
  const fromAddress = suggestedAccountId
    ? s.accounts.get(suggestedAccountId)?.channel
    : null;
  const fromTags = tagSuggestion(e);
  const suggestedChannel = fromTags ?? fromAddress ?? null;
  const tags = [...e.customerTags, ...e.orderTags].map((t) => t.toLowerCase());
  const businessTags = tags.some((t) => BUSINESS_TAGS.includes(t));
  const wholesaleProduct = e.productTitles.some((t) =>
    /\bwholesale\b/i.test(t),
  );
  const invoicedProduct = e.productTitles.some((t) =>
    /ach\s*\/\s*invoiced|\binvoiced\b/i.test(t),
  );
  const zeroInvoiced =
    e.netMerchandise === 0 &&
    (e.merchandiseValue === null || e.merchandiseValue === 0) &&
    (invoicedProduct || (businessTags && e.productTitles.length > 0));
  let channel: Channel =
    override?.channel ?? binding?.channel ?? account?.channel ?? "ecomm";
  let method = override
    ? "order_override"
    : binding
      ? binding.channel
        ? "customer"
        : "account"
      : "default";
  // After workbook coverage, hints are review prompts. Until an admin maps
  // the customer/order, their recorded sales remain in default E-commerce.
  const provisionalEcomm =
    !override && !binding && e.date > REVIEWED_WORKBOOK_COVERAGE.end;
  const reasons: string[] = [];
  if (!override && !binding) {
    if (!e.identityPresent) reasons.push("identity_pending");
    if (businessTags) reasons.push("business_tags");
    if (wholesaleProduct) reasons.push("wholesale_product");
    if (invoicedProduct) reasons.push("invoiced_product");
    if (candidateAccounts.size) reasons.push("address_match");
    if (reasons.length) {
      channel = provisionalEcomm ? "ecomm" : "unclassified";
      method = "suggestion";
    }
  }
  if (!override && binding) {
    if (binding.requireReview || account?.requireReview) {
      reasons.push("account_requires_review");
      channel = "unclassified";
    }
    if (
      // An explicitly confirmed customer mapping is authoritative. Shopify
      // tags remain hints for unconfirmed mappings, not a second assignment.
      binding.source !== "admin" &&
      (tagConflict(e) || (fromTags && fromTags !== channel)) &&
      !binding.acceptedSignals.includes(signal(e))
    ) {
      reasons.push("conflicting_evidence");
      channel = "unclassified";
    }
  }
  const staleIdentity =
    e.financialUpdated !== null &&
    (e.identityUpdated === null ||
      Date.parse(e.identityUpdated) < Date.parse(e.financialUpdated));
  if (!override && staleIdentity) {
    if (!reasons.includes("identity_pending")) reasons.push("identity_pending");
    if (!provisionalEcomm) channel = "unclassified";
    method = "suggestion";
  }
  if (channel === "unclassified" && !reasons.length)
    reasons.push("unmapped_customer");
  if (zeroInvoiced) reasons.push("missing_invoice_amount");
  const evidenceHash = fingerprint({
    order: e.orderId,
    customer: e.customerId,
    tags: signal(e),
    titles: e.productTitles,
    net: e.netMerchandise,
    gross: e.merchandiseValue,
    reasons,
    accountId,
    channel,
  });
  const dismissed = s.resolutions.get(e.orderId) === evidenceHash;
  // Acknowledging a financial flag never conceals an unresolved category.
  const reviewNeeded =
    reasons.length > 0 && !(dismissed && channel !== "unclassified");
  return {
    ...e,
    customerMapping: binding
      ? {
          accountId: binding.accountId,
          channel: binding.channel,
          requireReview: binding.requireReview,
        }
      : null,
    channel,
    accountId,
    accountName: account?.name ?? null,
    method,
    reasons,
    reviewNeeded,
    suggestedChannel,
    suggestedAccountId,
    evidenceHash,
    requireReview: Boolean(binding?.requireReview || account?.requireReview),
    shippingAddress: formatAddress(e.shipping),
    billingAddress: formatAddress(e.billing),
    shopifyUrl: `https://admin.shopify.com/store/dunn-brothers-coffee/orders/${e.orderId}`,
  };
}
function formatAddress(a: Address | null) {
  return a
    ? [
        a.company,
        a.address1,
        a.address2,
        a.city,
        a.provinceCode,
        a.zip,
        a.countryCodeV2,
      ]
        .filter(Boolean)
        .join(", ")
    : null;
}
export type Classification = ReturnType<typeof classify>;
