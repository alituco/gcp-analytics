import { BRAND, SHOP_DOMAIN } from "./filters";
import type { OrderRow } from "./summary";
import type { WorkbookReviewActor } from "./workbookExclusions";

export type SalesInclusionDecision = {
  version: 1;
  brand: typeof BRAND;
  shopDomain: typeof SHOP_DOMAIN;
  orderId: string;
  mode: "include" | "exclude";
  reason: string;
  actor: WorkbookReviewActor;
  savedAt: string;
};

/** An admin's order-specific choice persists through captures and customer relinks. */
export function salesInclusionDecision(
  order: OrderRow,
): SalesInclusionDecision | null {
  const value = (
    order.invoice_reporting as {
      salesInclusion?: Partial<SalesInclusionDecision>;
    } | null
  )?.salesInclusion;
  if (
    !value ||
    value.version !== 1 ||
    value.brand !== BRAND ||
    value.shopDomain !== SHOP_DOMAIN ||
    value.orderId !== order.id ||
    !["include", "exclude"].includes(value.mode ?? "") ||
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.length > 500 ||
    !value.actor ||
    typeof value.actor.id !== "string" ||
    !value.actor.id ||
    (value.actor.name !== null && typeof value.actor.name !== "string") ||
    (value.actor.email !== null && typeof value.actor.email !== "string") ||
    typeof value.savedAt !== "string" ||
    !Number.isFinite(Date.parse(value.savedAt))
  )
    return null;
  return value as SalesInclusionDecision;
}
