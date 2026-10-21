import { createHash } from "node:crypto";
import type { OrderRow } from "./summary";
import type { WorkbookReviewActor } from "./workbookExclusions";

export type ShippingEvent = {
  date?: string;
  reason: string;
  action: string;
  lineType: string;
  total: number;
  tax: number;
};
export type ShippingDecision = {
  version: 1;
  orderId: string;
  currency: string;
  amount: string;
  initialEvidenceHash: string;
  reason: string;
  source: string | null;
  actor: WorkbookReviewActor;
  savedAt: string;
};

export function initialShippingEvidence(
  order: OrderRow,
  events: ShippingEvent[],
) {
  const initial = events.filter(
    (event) => event.reason === "ORDER" && event.action === "ORDER",
  );
  const shipping = initial.filter((event) => event.lineType === "SHIPPING");
  const initialDate =
    [
      ...initial
        .map((event) => event.date)
        .filter((date): date is string => !!date),
    ].sort()[0] ?? order.date;
  const originalInitial = shipping.reduce(
    (sum, event) => sum + event.total - event.tax,
    0,
  );
  const initialEvidenceHash = createHash("sha256")
    .update(
      JSON.stringify({
        order: order.id,
        currency: order.currency,
        initialDate,
        shipping: shipping
          .map((event) => ({
            date: event.date ?? null,
            total: event.total,
            tax: event.tax,
          }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      }),
    )
    .digest("hex");
  return { initialDate, originalInitial, initialEvidenceHash };
}

/** A later refund or edit does not invalidate the accepted initial charge. */
export function shippingDecision(
  order: OrderRow,
  events: ShippingEvent[],
): ShippingDecision | null {
  const value = (
    order.invoice_reporting as {
      shippingDecision?: Partial<ShippingDecision>;
    } | null
  )?.shippingDecision;
  if (
    !value ||
    value.version !== 1 ||
    value.orderId !== order.id ||
    !order.currency ||
    value.currency !== order.currency ||
    typeof value.amount !== "string" ||
    !/^\d{1,8}\.\d{2}$/.test(value.amount) ||
    value.initialEvidenceHash !==
      initialShippingEvidence(order, events).initialEvidenceHash ||
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.length > 500 ||
    (value.source !== null &&
      (typeof value.source !== "string" || value.source.length > 250)) ||
    !value.actor ||
    typeof value.actor.id !== "string" ||
    !value.actor.id ||
    (value.actor.name !== null && typeof value.actor.name !== "string") ||
    (value.actor.email !== null && typeof value.actor.email !== "string") ||
    typeof value.savedAt !== "string" ||
    !Number.isFinite(Date.parse(value.savedAt))
  )
    return null;
  return value as ShippingDecision;
}

/** All amounts are integer cents. Apply the difference once; leave subsequent signed events intact. */
export function shippingOverride(order: OrderRow, events: ShippingEvent[]) {
  const { initialDate, originalInitial } = initialShippingEvidence(
    order,
    events,
  );
  const decision = shippingDecision(order, events);
  const initialAmount = decision
    ? Math.round(Number(decision.amount) * 100)
    : originalInitial;
  const laterChanges = events
    .filter(
      (event) =>
        event.lineType === "SHIPPING" &&
        !(event.reason === "ORDER" && event.action === "ORDER"),
    )
    .reduce((sum, event) => sum + event.total - event.tax, 0);
  return {
    decision,
    stale:
      !!(order.invoice_reporting as { shippingDecision?: unknown } | null)
        ?.shippingDecision && !decision,
    initialDate,
    originalInitial,
    initialAmount,
    laterChanges,
    adjustment: initialAmount - originalInitial,
    reportedNet: initialAmount + laterChanges,
  };
}
