import type {
  PricingAdjustmentReversalEvent,
  PricingHistoryDecision,
  PricingMode,
  PricingOrder,
  PricingOrderSummary,
  PricingReviewScope,
} from "./pricingApi";
import type { BusinessChannel } from "./types";
import { formatMoney } from "./utils";
import { REPORTING_TIMEZONE } from "./fiscalPeriods";

export function pricingDecisionLabel(
  decision: PricingHistoryDecision | null | undefined,
  currency: string | null,
): string {
  if (!decision) return "Decision unavailable";
  if (decision.mode === "manual_amount") {
    const amount =
      typeof decision.amount === "string"
        ? parseMerchandiseAmount(decision.amount)
        : null;
    return amount === null
      ? "Confirmed product price (amount unavailable)"
      : `Product price: ${formatMoney(amount, decision.currency || currency)}`;
  }
  if (decision.mode === "keep_discount") return "Keep discount";
  if (decision.mode === "restore_discount") return "Add discount back";
  return decision.mode === "default"
    ? "Automatic pricing"
    : "Decision unavailable";
}

export function pricingSavedTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: REPORTING_TIMEZONE,
        timeZoneName: "short",
      }).format(date)
    : "Time unavailable";
}

export const PRICING_CHANNEL_LABELS: Record<BusinessChannel, string> = {
  ecomm: "E-commerce",
  wholesale: "Wholesale",
  fh_roasted: "FH Roasted",
  cpg: "CPG",
  unclassified: "Unclassified",
};
const known = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function matchesPricingReviewScope(
  order: Pick<
    PricingOrderSummary,
    "missingPrice" | "invoiceAdjustmentReversed"
  >,
  scope: PricingReviewScope,
): boolean {
  if (scope === "missing") return order.missingPrice;
  if (scope === "reversed")
    return (
      known(order.invoiceAdjustmentReversed) &&
      order.invoiceAdjustmentReversed > 0
    );
  return true;
}

export function pricingReviewLabel(order: PricingOrderSummary): string {
  if (
    known(order.invoiceAdjustmentReversed) &&
    order.invoiceAdjustmentReversed > 0
  )
    return `${formatMoney(order.invoiceAdjustmentReversed, order.currency)} reversed`;
  if (order.pricingStale) return "Decision needs review";
  if (order.missingPrice) return "Missing original price";
  if (order.activeMode !== "default") return "Saved override";
  return order.defaultMode === "restore_discount"
    ? "Full discount restored"
    : "Discount deducted";
}

export function pricingReversalActionLabel(action: string): string {
  if (action === "RETURN") return "Product return";
  if (action === "UPDATE") return "Order edit";
  return "Pricing adjustment";
}

export function pricingCancellationDate(
  cancelledAt: string | null | undefined,
): string | null {
  if (!cancelledAt || !Number.isFinite(Date.parse(cancelledAt))) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(cancelledAt)) return cancelledAt;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(cancelledAt));
}

export function pricingReversalEvents(
  order: Pick<PricingOrder, "invoiceAdjustmentReversalEvents">,
): PricingAdjustmentReversalEvent[] {
  return (order.invoiceAdjustmentReversalEvents ?? []).filter(
    (event) =>
      /^\d{4}-\d{2}-\d{2}$/.test(event.date) &&
      Number.isFinite(Date.parse(event.date)) &&
      known(event.amount) &&
      event.amount > 0,
  );
}

export function pricingReversalExplanation(
  order: Pick<PricingOrder, "invoiceAdjustmentReversalEvents" | "currency">,
): string | null {
  const events = pricingReversalEvents(order);
  if (!events.length) return null;
  const amount =
    events.reduce((sum, event) => sum + Math.round(event.amount * 100), 0) /
    100;
  const actions = new Set(events.map((event) => event.action));
  const cause =
    actions.size === 1 && actions.has("RETURN")
      ? "Product returns"
      : actions.size === 1 && actions.has("UPDATE")
        ? "Order edits"
        : actions.size === 2 && actions.has("RETURN") && actions.has("UPDATE")
          ? "Product returns and order edits"
          : "Pricing adjustments";
  return `${cause} reversed ${formatMoney(amount, order.currency)} of previously added value.`;
}
export function priceDifference(
  after: number | null,
  before: number | null,
): number | null {
  return known(after) && known(before)
    ? (Math.round(after * 100) - Math.round(before * 100)) / 100
    : null;
}
export function parseMerchandiseAmount(value: string): number | null {
  return /^\d{1,8}(?:\.\d{1,2})?$/.test(value.trim())
    ? Math.round(Number(value.trim()) * 100) / 100
    : null;
}
export function orderPricePreview(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
): number | null {
  if (mode !== "manual_amount") return order.options[mode];
  const merchandise = parseMerchandiseAmount(amount);
  if (
    merchandise === null ||
    !known(order.netMerchandise) ||
    !known(order.shipping)
  )
    return null;
  return (
    (Math.round(order.netMerchandise * 100) +
      Math.round(order.shipping * 100) +
      (order.manualAppliesInPeriod ? Math.round(merchandise * 100) : 0)) /
    100
  );
}
export function totalPricePreview(
  total: number | null,
  current: number | null,
  preview: number | null,
): number | null {
  if (!known(total) || !known(current) || !known(preview)) return null;
  return (
    (Math.round(total * 100) -
      Math.round(current * 100) +
      Math.round(preview * 100)) /
    100
  );
}
export function defaultPriceExplanation(order: PricingOrder): string {
  if (order.defaultMode === "manual_amount")
    return "Shopify has no original merchandise price to recover. Enter a confirmed amount, or leave this order flagged.";
  if (order.defaultMode === "restore_discount")
    return "FH Roasted merchandise was fully discounted to $0. We restore its recorded original value; returns still reduce sales.";
  return "Keep the discount deducted. Partial discounts reduce sales unless you have evidence that the full amount was billed elsewhere.";
}
export function changedOutsidePeriod(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
  start: string,
  end: string,
) {
  if (mode === "manual_amount") {
    return (
      parseMerchandiseAmount(amount) !== null &&
      parseMerchandiseAmount(amount) !==
        (parseMerchandiseAmount(order.manualAmount ?? "") ?? 0) &&
      !!order.manualDate &&
      (order.manualDate < start || order.manualDate > end)
    );
  }
  return order.impactDates.some(
    (date) =>
      (date.date < start || date.date > end) &&
      priceDifference(date[mode], date.current) !== 0,
  );
}

export function datedPricePreview(
  order: PricingOrder,
  date: PricingOrder["impactDates"][number],
  mode: PricingMode,
  amount: string,
): number | null {
  if (mode !== "manual_amount") return date[mode];
  if (date.date !== order.manualDate) return date.current;
  const entered = parseMerchandiseAmount(amount);
  if (entered === null || !known(date.current)) return null;
  const saved = parseMerchandiseAmount(order.manualAmount ?? "") ?? 0;
  return (
    (Math.round(date.current * 100) -
      Math.round(saved * 100) +
      Math.round(entered * 100)) /
    100
  );
}
