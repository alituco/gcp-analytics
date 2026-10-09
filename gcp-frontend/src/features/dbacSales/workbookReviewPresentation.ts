import type {
  WorkbookOrderReviewData,
  WorkbookReviewMode,
} from "./workbookReviewApi";

export const WORKBOOK_REVIEW_REASONS = {
  shipping_label: "Shipping-label order",
  cancelled: "Cancelled order",
  duplicate: "Duplicate order",
  valid_sale: "Valid sale missing from workbook",
  other: "Other",
} as const;
export type WorkbookReviewReason = keyof typeof WORKBOOK_REVIEW_REASONS;
export function reviewReason(
  reason: WorkbookReviewReason | "",
  note: string,
): string {
  if (!reason) return "";
  if (reason === "other") return note.trim();
  return `${WORKBOOK_REVIEW_REASONS[reason]}${note.trim() ? ` — ${note.trim()}` : ""}`;
}
export function reviewImpact(
  impact: WorkbookOrderReviewData["impacts"][number],
  state: WorkbookOrderReviewData["state"],
  mode: WorkbookReviewMode,
) {
  const sales = mode === "include" ? impact.include : 0;
  const difference =
    sales === null || impact.current === null
      ? null
      : (Math.round(sales * 100) - Math.round(impact.current * 100)) / 100;
  const currentOrders =
    impact.currentOrders ?? (state === "included" ? impact.orders : 0);
  const orderDifference =
    (mode === "include" ? impact.orders : 0) - currentOrders;
  return { sales, difference, orderDifference };
}
export function reviewSignals(order: WorkbookOrderReviewData["order"]) {
  const signals: string[] = [];
  if (order.cancelledAt) signals.push("Cancelled in Shopify");
  if (order.items.some((item) => /\bshipping[\s-]+label\b/i.test(item.title)))
    signals.push("Contains a “Shipping Label” product");
  return signals;
}
export function reviewActor(actor: {
  name: string | null;
  email: string | null;
  id: string;
}) {
  return actor.name?.trim() || actor.email?.trim() || `User ${actor.id}`;
}
