import type { OrderRow } from "./summary";
import { reportingDate } from "./reportingDates";
import { validDate } from "./filters";
import { createHash } from "node:crypto";
import { invoiceFinancialHash } from "./invoiceValues";
import { financialHistory } from "./financialHistory";
import { salesInclusionDecision } from "./salesInclusionDecision";
import { reportingEvidence } from "./reportingEvidence";

export type WorkbookExclusion = {
  version: 1;
  orderId: string;
  customerId: string;
  channel: "wholesale" | "fh_roasted" | "cpg";
  scope: "invoice_values";
  reason: "absent_from_reviewed_workbook";
  coverageStart: string;
  cutoff: string;
  reportingDate: string;
  source: string;
};

// An explicit decision about one historical order, never an automatic rule
// excluding future orders because a static workbook does not contain them.
export function workbookExclusion(
  order: OrderRow,
  classification:
    | { channel: string; customerId?: string | null; requireReview?: boolean }
    | undefined,
): WorkbookExclusion | null {
  const record = originalWorkbookExclusion(order);
  if (
    !record ||
    classification?.customerId !== record.customerId ||
    classification?.channel !== record.channel ||
    classification?.requireReview ||
    record.reportingDate !== reportingDate(order, "invoice")
  )
    return null;
  return record;
}

function originalWorkbookExclusion(order: OrderRow): WorkbookExclusion | null {
  const record = (
    order.invoice_reporting as {
      workbookExclusion?: Partial<WorkbookExclusion>;
    } | null
  )?.workbookExclusion;
  if (
    !record ||
    record.version !== 1 ||
    record.orderId !== order.id ||
    record.scope !== "invoice_values" ||
    record.reason !== "absent_from_reviewed_workbook" ||
    !/^gid:\/\/shopify\/Customer\/\d+$/.test(record.customerId ?? "") ||
    !["wholesale", "fh_roasted", "cpg"].includes(record.channel ?? "") ||
    !/^workbook:[a-f0-9]{64}$/.test(record.source ?? "")
  )
    return null;
  try {
    const start = validDate(record.coverageStart),
      end = validDate(record.cutoff),
      date = validDate(record.reportingDate);
    if (start > date || date > end) return null;
  } catch {
    return null;
  }
  return record as WorkbookExclusion;
}

// Reviewed workbook: first revenue date through Dashboard's as-of date. Future
// dated rows in the workbook do not extend the period in which absence is known.
export const REVIEWED_WORKBOOK_COVERAGE = {
  start: "2024-12-29",
  end: "2026-10-02",
} as const;

// FY2026 P10 starts October 5 in Dunn's fiscal calendar. This is a fixed
// migration cutoff, not P10 of every year. Future orders never depend on Excel.
export const CUSTOMER_MAPPING_START = "2026-10-05";
export function historicalWorkbookFlag(
  order: OrderRow,
): WorkbookExclusion | null {
  if (
    order.date < REVIEWED_WORKBOOK_COVERAGE.start ||
    order.date > REVIEWED_WORKBOOK_COVERAGE.end ||
    order.date >= CUSTOMER_MAPPING_START
  )
    return null;
  // Retain the original flag after a remap or evidence refresh. A changed order
  // must be reviewed again; a changed invoice date must never silently approve it.
  const decision = originalWorkbookExclusion(order);
  return decision &&
    decision.coverageStart <= order.date &&
    order.date <= decision.cutoff &&
    decision.reportingDate >= REVIEWED_WORKBOOK_COVERAGE.start &&
    decision.reportingDate <= REVIEWED_WORKBOOK_COVERAGE.end &&
    decision.reportingDate < CUSTOMER_MAPPING_START
    ? decision
    : null;
}

export type WorkbookReviewActor = {
  id: string;
  name: string | null;
  email: string | null;
};
export type WorkbookReview = {
  version: 1;
  orderId: string;
  mode: "include" | "exclude";
  reason: string;
  actor: WorkbookReviewActor;
  savedAt: string;
  evidenceHash: string;
};
type Classification = Parameters<typeof workbookExclusion>[1];

/** Bind decisions to the actual receipt and identity, without invalidating on unrelated sync timestamps. */
export function workbookReviewHash(
  order: OrderRow,
  classification: Classification,
): string {
  const reporting = {
    ...((reportingEvidence(order) as Record<string, unknown> | null) ?? {}),
  };
  delete reporting.workbookReview;
  // Generic order inclusion is a separate admin decision. Resetting it restores
  // the original reviewed policy without making that review artificially stale.
  delete reporting.salesInclusion;
  // Correcting shipping is a separate financial decision, not a retraction
  // of the administrator's decision to include or exclude this order.
  delete reporting.shippingDecision;
  return createHash("sha256")
    .update(
      JSON.stringify({
        order: order.id,
        date: order.date,
        currency: order.currency,
        cancelledAt: order.cancelled_at ?? null,
        isTest: order.is_test === true,
        payment: order.payment_status ?? null,
        fulfillment: order.fulfillment_status ?? null,
        financial: invoiceFinancialHash(order),
        financialComplete: financialHistory(order).complete,
        reporting,
        customerId: classification?.customerId ?? null,
        channel: classification?.channel ?? null,
        requireReview: classification?.requireReview === true,
      }),
    )
    .digest("hex");
}
export function workbookReviewToken(
  order: OrderRow,
  classification: Classification,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        evidence: workbookReviewHash(order, classification),
        review:
          (order.invoice_reporting as { workbookReview?: unknown } | null)
            ?.workbookReview ?? null,
      }),
    )
    .digest("hex");
}
export function workbookReview(
  order: OrderRow,
  classification: Classification,
): WorkbookReview | null {
  const r = (
    order.invoice_reporting as {
      workbookReview?: Partial<WorkbookReview>;
    } | null
  )?.workbookReview;
  if (
    !historicalWorkbookFlag(order) ||
    !r ||
    r.version !== 1 ||
    r.orderId !== order.id ||
    !["include", "exclude"].includes(r.mode ?? "") ||
    typeof r.reason !== "string" ||
    r.reason.trim().length < 3 ||
    !r.actor ||
    typeof r.actor.id !== "string" ||
    !r.actor.id ||
    (r.actor.name !== null && typeof r.actor.name !== "string") ||
    (r.actor.email !== null && typeof r.actor.email !== "string") ||
    typeof r.savedAt !== "string" ||
    !Number.isFinite(Date.parse(r.savedAt)) ||
    r.evidenceHash !== workbookReviewHash(order, classification)
  )
    return null;
  return r as WorkbookReview;
}
export function workbookReviewState(
  order: OrderRow,
  classification: Classification,
) {
  const manual = salesInclusionDecision(order);
  if (manual && historicalWorkbookFlag(order))
    return {
      state:
        manual.mode === "include"
          ? ("included" as const)
          : ("excluded" as const),
      stale: false,
      review: manual,
      activeManualOverride: true,
    };
  const review = workbookReview(order, classification);
  return {
    state:
      review?.mode === "include"
        ? ("included" as const)
        : review?.mode === "exclude"
          ? ("excluded" as const)
          : ("pending" as const),
    stale:
      !!(order.invoice_reporting as { workbookReview?: unknown } | null)
        ?.workbookReview && !review,
    review,
    activeManualOverride: false,
  };
}
export function historicalSalesExclusion(
  order: OrderRow,
  classification: Classification,
): WorkbookExclusion | null {
  const flag = historicalWorkbookFlag(order);
  return flag && workbookReview(order, classification)?.mode !== "include"
    ? flag
    : null;
}
