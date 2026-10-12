import type { OrderRow } from "./summary";

/** Awareness reviews never change financial evidence or an order's inclusion. */
export function reportingEvidence(
  order: Pick<OrderRow, "invoice_reporting">,
): unknown {
  const raw = order.invoice_reporting ?? null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const evidence = { ...(raw as Record<string, unknown>) };
  delete evidence.ongoingReview;
  return Object.keys(evidence).length ? evidence : null;
}
