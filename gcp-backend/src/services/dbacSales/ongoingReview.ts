import { createHash } from "node:crypto";
import { financialHistory } from "./financialHistory";
import { invoiceFinancialHash } from "./invoiceValues";
import { REVIEWED_WORKBOOK_COVERAGE } from "./workbookExclusions";
import type { WorkbookReviewActor } from "./workbookExclusions";
import {
  BUSINESS_TAGS,
  type Classification,
} from "../shopifyChannels/classifier";
import type { OrderRow } from "./summary";

export const ONGOING_REVIEW_START = new Date(
  Date.parse(REVIEWED_WORKBOOK_COVERAGE.end) + 86_400_000,
)
  .toISOString()
  .slice(0, 10);
export const ONGOING_MERCHANDISE_THRESHOLD = 200;
export type OngoingReviewDecision = {
  version: 1;
  orderId: string;
  mode: "dismiss";
  revision: number;
  reason: string;
  actor: WorkbookReviewActor;
  savedAt: string;
  evidenceHash: string;
};
type OngoingReviewRecord = Omit<OngoingReviewDecision, "mode"> & {
  mode: "dismiss" | "reopen";
};

export function ongoingReporting(order: OrderRow): Record<string, unknown> {
  const value = order.invoice_reporting;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The actual initial merchandise price excludes shipping and item tax. */
export function originalMerchandiseValue(order: OrderRow): number | null {
  const history = financialHistory(order);
  if (!history.complete) return null;
  const cents = history.events
    .filter(
      (event) =>
        event.reason === "ORDER" &&
        event.action === "ORDER" &&
        event.lineType === "PRODUCT",
    )
    .reduce((sum, event) => sum + event.total - event.tax + event.discount, 0);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents / 100 : null;
}

export function ongoingReviewCandidate(
  order: OrderRow,
  classification: Classification | undefined,
): boolean {
  return (
    !order.is_test &&
    order.date >= ONGOING_REVIEW_START &&
    ((classification?.channel === "ecomm" &&
      ["default", "suggestion"].includes(classification.method) &&
      !classification.customerMapping &&
      !classification.accountId) ||
      (classification?.channel === "unclassified" &&
        classification.method !== "order_override" &&
        classification.reviewNeeded))
  );
}

/** Match JSONB's key order so hashes from existing database reads stay valid. */
function jsonbValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonbValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(
        ([a], [b]) =>
          Buffer.byteLength(a) - Buffer.byteLength(b) ||
          Buffer.compare(Buffer.from(a), Buffer.from(b)),
      )
      .map(([key, entry]) => [key, jsonbValue(entry)]),
  );
}
function orderedRecord(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  return Object.fromEntries([
    ...keys.flatMap((key) => entries.filter(([name]) => name === key)),
    ...entries.filter(([name]) => !keys.includes(name)),
  ]);
}
function reviewEvidenceHash(
  order: OrderRow,
  classification: Classification | undefined,
  legacyExclusion = false,
): string {
  const reporting = ongoingReporting(order);
  // Early atomic exclusions hashed this insertion order before JSONB reordered
  // the decision. Recognize those saved dismissals without changing any values.
  const inclusion = legacyExclusion
    ? orderedRecord(reporting.salesInclusion, [
        "version",
        "brand",
        "shopDomain",
        "orderId",
        "mode",
        "actor",
        "reason",
        "savedAt",
      ])
    : jsonbValue(reporting.salesInclusion ?? null);
  if (legacyExclusion && inclusion && typeof inclusion === "object")
    (inclusion as Record<string, unknown>).actor = orderedRecord(
      (inclusion as Record<string, unknown>).actor,
      ["id", "name", "email"],
    );
  return createHash("sha256")
    .update(
      JSON.stringify({
        order: order.id,
        date: order.date,
        currency: order.currency,
        cancelled: order.cancelled_at ?? null,
        test: order.is_test === true,
        complete: financialHistory(order).complete,
        financial: invoiceFinancialHash(order),
        pricing: legacyExclusion
          ? (reporting.pricingDecision ?? null)
          : jsonbValue(reporting.pricingDecision ?? null),
        merchandise: legacyExclusion
          ? (reporting.merchandiseResolution ?? null)
          : jsonbValue(reporting.merchandiseResolution ?? null),
        ...(reporting.shippingDecision
          ? {
              shipping: legacyExclusion
                ? reporting.shippingDecision
                : jsonbValue(reporting.shippingDecision),
            }
          : {}),
        inclusion: inclusion ?? null,
        customer: classification?.customerId ?? null,
        name: classification?.customerName ?? null,
        company: classification?.company ?? null,
        shippingAddress: classification?.shippingAddress ?? null,
        billingAddress: classification?.billingAddress ?? null,
        customerTags: [...(classification?.customerTags ?? [])].sort(),
        orderTags: [...(classification?.orderTags ?? [])].sort(),
        productTitles: [...(classification?.productTitles ?? [])].sort(),
        channel: classification?.channel ?? null,
        method: classification?.method ?? null,
        reasons: [...(classification?.reasons ?? [])].sort(),
        binding: classification?.customerMapping ?? null,
        account: classification?.accountId ?? null,
        requireReview: classification?.requireReview === true,
      }),
    )
    .digest("hex");
}
/** Ignore capture timestamps/global revisions and survive JSONB key reordering. */
export function ongoingReviewHash(
  order: OrderRow,
  classification: Classification | undefined,
): string {
  return reviewEvidenceHash(order, classification);
}

function savedDecision(order: OrderRow): OngoingReviewRecord | null {
  const raw = ongoingReporting(order).ongoingReview;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Partial<OngoingReviewRecord>;
  if (
    value.version !== 1 ||
    value.orderId !== order.id ||
    !["dismiss", "reopen"].includes(value.mode ?? "") ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 1 ||
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.length > 500 ||
    !value.actor ||
    typeof value.actor.id !== "string" ||
    !value.actor.id ||
    (value.actor.name !== null && typeof value.actor.name !== "string") ||
    (value.actor.email !== null && typeof value.actor.email !== "string") ||
    typeof value.savedAt !== "string" ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    typeof value.evidenceHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.evidenceHash)
  )
    return null;
  return value as OngoingReviewRecord;
}

const REASON_LABELS: Record<string, string> = {
  identity_pending: "Customer details need syncing",
  business_tags: "Business tags need a channel",
  wholesale_product: "Wholesale product needs a channel",
  invoiced_product: "Invoiced product needs a channel",
  address_match: "Address matches a company",
  account_requires_review: "Customer mapping needs review",
  conflicting_evidence: "Customer and order details disagree",
  unmapped_customer: "Customer has no confirmed channel",
};

export type OngoingReviewReason = { code: string; label: string };
function reviewReasons(
  classification: Classification | undefined,
  highValueUnmapped: boolean,
  categoryReview: boolean,
): OngoingReviewReason[] {
  const details: OngoingReviewReason[] = [];
  for (const code of new Set(classification?.reasons ?? [])) {
    if (code === "business_tags") {
      const tags: OngoingReviewReason[] = [];
      for (const [source, values] of [
        ["Customer", classification?.customerTags ?? []],
        ["Order", classification?.orderTags ?? []],
      ] as const)
        for (const tag of new Set(values))
          if (BUSINESS_TAGS.includes(tag.toLowerCase()))
            tags.push({ code, label: `${source} tag: ${tag}` });
      details.push(
        ...(tags.length ? tags : [{ code, label: "Business tag found" }]),
      );
    } else
      details.push({
        code,
        label:
          code === "missing_invoice_amount"
            ? "Invoice amount may be missing"
            : (REASON_LABELS[code] ?? "Channel needs review"),
      });
  }
  if (highValueUnmapped)
    details.push({
      code: "high_value_unmapped",
      label: "No customer mapping · products over $200",
    });
  if (!details.length && categoryReview)
    details.push({ code: "unmapped_customer", label: "Channel needs review" });
  return details;
}

export function ongoingReviewState(
  order: OrderRow,
  classification: Classification | undefined,
) {
  const merchandiseValue = originalMerchandiseValue(order);
  const candidate = ongoingReviewCandidate(order, classification);
  const rule =
    classification?.channel === "unclassified" ||
    (classification?.reviewNeeded &&
      classification.reasons.some((reason) =>
        Object.hasOwn(REASON_LABELS, reason),
      ))
      ? ("category_review" as const)
      : ("high_value_unmapped" as const);
  const eligible =
    candidate &&
    (rule === "category_review" ||
      (merchandiseValue !== null &&
        merchandiseValue > ONGOING_MERCHANDISE_THRESHOLD));
  const highValueUnmapped =
    candidate &&
    !classification?.customerMapping &&
    !classification?.accountId &&
    merchandiseValue !== null &&
    merchandiseValue > ONGOING_MERCHANDISE_THRESHOLD;
  const saved = savedDecision(order);
  const decision =
    eligible &&
    saved?.mode === "dismiss" &&
    (saved.evidenceHash === ongoingReviewHash(order, classification) ||
      (ongoingReporting(order).salesInclusion != null &&
        saved.evidenceHash === reviewEvidenceHash(order, classification, true)))
      ? (saved as OngoingReviewDecision)
      : null;
  return {
    eligible,
    // A once-reviewed receipt becoming incomplete must remain visibly pending.
    visible: candidate && (eligible || (merchandiseValue === null && !!saved)),
    merchandiseValue,
    rule,
    why:
      rule === "category_review"
        ? (classification?.reasons
            .map((reason) => REASON_LABELS[reason])
            .find(Boolean) ?? "Channel needs review")
        : "No mapping · merchandise over $200",
    reasons: classification?.reasons ?? [],
    reasonDetails: reviewReasons(
      classification,
      highValueUnmapped,
      rule === "category_review",
    ),
    state: decision ? ("reviewed" as const) : ("pending" as const),
    decision,
    stale: saved?.mode === "dismiss" && !decision,
    reason: !candidate
      ? ("mapped_or_outside_review" as const)
      : merchandiseValue === null
        ? ("financial_history_incomplete" as const)
        : !eligible
          ? ("below_threshold" as const)
          : null,
  };
}

export function ongoingReviewToken(
  order: OrderRow,
  classification: Classification | undefined,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        evidence: ongoingReviewHash(order, classification),
        decision: ongoingReporting(order).ongoingReview ?? null,
      }),
    )
    .digest("hex");
}
