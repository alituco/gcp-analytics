import { createHash } from "node:crypto";
import { invoiceFinancialHash } from "./invoiceValues";
import { financialHistory } from "./financialHistory";
import {
  historicalSalesExclusion,
  workbookExclusion,
  workbookReview,
} from "./workbookExclusions";
import { salesInclusionDecision } from "./salesInclusionDecision";
import type { OrderRow } from "./summary";
import type { DbacFilters } from "./types";
import { reportingEvidence } from "./reportingEvidence";

type Scope = Pick<DbacFilters, "workbookHistory" | "invoiceValues">;
type Classification = Parameters<typeof historicalSalesExclusion>[1];
export function salesInclusionState(
  order: OrderRow,
  classification: Classification,
  scope: Scope = { workbookHistory: true },
) {
  const decision = salesInclusionDecision(order);
  const reporting = {
    ...((order.invoice_reporting as Record<string, unknown> | null) ?? {}),
  };
  delete reporting.salesInclusion;
  const defaultOrder = { ...order, invoice_reporting: reporting };
  const defaultReview = workbookReview(defaultOrder, classification);
  const defaultExcluded = !!(
    (scope.workbookHistory &&
      historicalSalesExclusion(defaultOrder, classification)) ||
    (scope.invoiceValues && workbookExclusion(defaultOrder, classification))
  );
  const defaultMode =
    defaultExcluded || order.is_test
      ? ("exclude" as const)
      : ("include" as const);
  const included =
    !order.is_test && (decision?.mode ?? defaultMode) === "include";
  return {
    state: included ? ("included" as const) : ("excluded" as const),
    mode: decision?.mode ?? ("default" as const),
    defaultMode,
    defaultReason: defaultExcluded
      ? ("workbook_exclusion" as const)
      : ("automatic" as const),
    decision,
    effectiveDecision: decision ?? defaultReview,
    defaultReview,
    review: decision ?? defaultReview,
    stale: false,
  };
}
export function salesOrderIncluded(
  order: OrderRow,
  classification: Classification,
  scope: Scope,
): boolean {
  return salesInclusionState(order, classification, scope).state === "included";
}
export function salesInclusionToken(
  order: OrderRow,
  classification: Classification,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        id: order.id,
        date: order.date,
        currency: order.currency,
        isTest: order.is_test,
        cancelled: order.cancelled_at,
        payment: order.payment_status,
        fulfillment: order.fulfillment_status,
        updatedAt: order.updated_at,
        financial: invoiceFinancialHash(order),
        complete: financialHistory(order).complete,
        reporting: reportingEvidence(order),
        classification: classification ?? null,
      }),
    )
    .digest("hex");
}
