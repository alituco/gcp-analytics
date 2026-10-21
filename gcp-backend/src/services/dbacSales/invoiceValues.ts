import { createHash } from "node:crypto";
import type { OrderRow } from "./summary";

export type InvoiceRecord = {
  version: 1;
  orderId: string;
  currency: string;
  freight: string;
  freightDate: string;
  financialHash: string;
  source: string;
  sourceRow: number;
};

/** Parent refreshes don't invalidate evidence unless the financial events change. */
export function invoiceFinancialHash(
  order: Pick<OrderRow, "financial_history" | "currency">,
): string {
  const history = order.financial_history as {
    events?: Record<string, unknown>[];
  } | null;
  const events = Array.isArray(history?.events)
    ? history.events
        .map((e) => ({
          id: e.sale_id,
          agreement: e.agreement_id,
          date: e.happened_at,
          reason: e.agreement_reason,
          action: e.action_type,
          type: e.line_type,
          line: e.line_item_id,
          quantity: e.quantity,
          currency: e.currency,
          total: e.total_amount,
          tax: e.tax_amount,
          discount: e.discount_before_tax,
          afterTaxDiscount: e.discount_after_tax,
        }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    : [];
  return createHash("sha256")
    .update(JSON.stringify({ currency: order.currency, events }))
    .digest("hex");
}

export function invoiceRecord(order: OrderRow): InvoiceRecord | null {
  const value = order.invoice_reporting as Partial<InvoiceRecord> | null;
  const history = order.financial_history as { events?: unknown } | null;
  if (
    !Array.isArray(history?.events) ||
    history.events.some(
      (event) => !event || typeof event !== "object" || Array.isArray(event),
    )
  )
    return null;
  if (
    !value ||
    value.version !== 1 ||
    value.orderId !== order.id ||
    value.currency !== order.currency ||
    typeof value.freight !== "string" ||
    !/^\d+\.\d{2}$/.test(value.freight) ||
    !Number.isSafeInteger(Math.round(Number(value.freight) * 100)) ||
    typeof value.freightDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.freightDate) ||
    !Number.isFinite(Date.parse(value.freightDate)) ||
    new Date(value.freightDate).toISOString().slice(0, 10) !==
      value.freightDate ||
    typeof value.source !== "string" ||
    !value.source ||
    !Number.isSafeInteger(value.sourceRow) ||
    Number(value.sourceRow) < 1 ||
    value.financialHash !== invoiceFinancialHash(order)
  )
    return null;
  return value as InvoiceRecord;
}

export type EventEvidence = {
  date?: string;
  reason: string;
  action: string;
  lineType: string;
  total: number;
  tax: number;
  discount: number;
  quantity: number | null;
};

export type OrderPricingMode =
  | "default"
  | "keep_discount"
  | "restore_discount"
  | "manual_amount";
export type OrderPricingDecision = {
  version: 1;
  orderId: string;
  currency: string;
  mode: Exclude<OrderPricingMode, "default">;
  amount?: string;
  financialHash: string;
  source: string;
  actor: string;
  savedAt: string;
};

/** A saved decision applies only to the financial evidence the admin reviewed. */
export function orderPricingDecision(
  order: OrderRow,
): OrderPricingDecision | null {
  const r = (
    order.invoice_reporting as {
      pricingDecision?: Partial<OrderPricingDecision>;
    } | null
  )?.pricingDecision;
  if (
    !r ||
    r.version !== 1 ||
    r.orderId !== order.id ||
    r.currency !== order.currency ||
    !["keep_discount", "restore_discount", "manual_amount"].includes(
      r.mode ?? "",
    ) ||
    (r.mode === "manual_amount" &&
      (typeof r.amount !== "string" || !/^\d{1,8}\.\d{2}$/.test(r.amount))) ||
    typeof r.source !== "string" ||
    !r.source.trim() ||
    typeof r.actor !== "string" ||
    !r.actor ||
    typeof r.savedAt !== "string" ||
    !Number.isFinite(Date.parse(r.savedAt)) ||
    r.financialHash !== invoiceFinancialHash(order)
  )
    return null;
  return r as OrderPricingDecision;
}

export function canResolveMerchandise(events: EventEvidence[]): boolean {
  return events
    .filter((e) => e.lineType === "PRODUCT")
    .every((e) => e.reason === "ORDER" && e.action === "ORDER");
}

export type MerchandiseResolution = {
  version: 1;
  orderId: string;
  currency: string;
  amount: string;
  financialHash: string;
  source: string;
  actor: string;
  savedAt: string;
};

export function merchandiseResolution(
  order: OrderRow,
): MerchandiseResolution | null {
  const r = (
    order.invoice_reporting as {
      merchandiseResolution?: Partial<MerchandiseResolution>;
    } | null
  )?.merchandiseResolution;
  if (
    !r ||
    r.version !== 1 ||
    r.orderId !== order.id ||
    r.currency !== order.currency ||
    typeof r.amount !== "string" ||
    !/^\d{1,8}\.\d{2}$/.test(r.amount) ||
    typeof r.source !== "string" ||
    !r.source.trim() ||
    typeof r.actor !== "string" ||
    !r.actor ||
    typeof r.savedAt !== "string" ||
    !Number.isFinite(Date.parse(r.savedAt)) ||
    r.financialHash !== invoiceFinancialHash(order)
  )
    return null;
  return r as MerchandiseResolution;
}

export function invoicePolicy(
  order: OrderRow,
  events: EventEvidence[],
  isFh: boolean,
  hasShippingDecision = false,
) {
  const hasFreightEvidence =
    (order.invoice_reporting as { freight?: unknown } | null)?.freight !==
    undefined;
  const initial = events.filter(
    (e) =>
      e.reason === "ORDER" && e.lineType === "PRODUCT" && e.action === "ORDER",
  );
  const allFree =
    initial.length > 0 && initial.every((e) => e.total - e.tax === 0);
  const originalDiscount = initial.reduce((sum, e) => sum + e.discount, 0);
  const record = isFh ? invoiceRecord(order) : null;
  // Inspect individual events, not the net balance: a sale followed by a full
  // refund is not an order that was always free. Incomplete ledgers are rejected
  // by the reporting layer before their amounts can be used.
  const zeroValue =
    initial.length > 0 &&
    events.every((e) => e.total === 0 && e.tax === 0 && e.discount === 0) &&
    (!hasFreightEvidence || (record !== null && Number(record.freight) === 0));
  const pricedMerchandise = events.some(
    (e) =>
      e.lineType === "PRODUCT" && e.action !== "RETURN" && e.total - e.tax > 0,
  );
  const shipping = events.filter((e) => e.lineType === "SHIPPING");
  // An explicit undiscounted zero shipping event is usable for priced orders.
  // Fully discounted invoice orders still need their external freight record.
  const explicitFreeShipping =
    pricedMerchandise &&
    shipping.length > 0 &&
    shipping.every((e) => e.total === 0 && e.tax === 0 && e.discount === 0);
  const needsMerchandise =
    isFh &&
    allFree &&
    originalDiscount === 0 &&
    !zeroValue &&
    !pricedMerchandise &&
    initial.some((e) => (e.quantity ?? 0) > 0);
  const decision = orderPricingDecision(order);
  const manual =
    needsMerchandise &&
    canResolveMerchandise(events) &&
    decision?.mode === "manual_amount"
      ? decision
      : null;
  const resolution = manual
    ? { ...manual, amount: manual.amount! }
    : needsMerchandise
      ? merchandiseResolution(order)
      : null;
  const activeMode: OrderPricingMode =
    decision &&
    (!needsMerchandise || decision.mode === "manual_amount") &&
    (decision.mode !== "manual_amount" || manual)
      ? decision.mode
      : "default";
  return {
    recover: isFh && allFree && originalDiscount > 0,
    activeMode,
    needsMerchandise,
    missingMerchandise: needsMerchandise && !resolution,
    merchandiseResolution: resolution,
    merchandiseDate: initial
      .map((e) => e.date)
      .filter((d): d is string => !!d)
      .sort()[0],
    record,
    // A real shipping sale/return establishes a net amount; a discounted list
    // shipping rate is not an external invoice charge or proof of free freight.
    capturedFreight:
      hasShippingDecision ||
      !isFh ||
      (!hasFreightEvidence &&
        (zeroValue ||
          explicitFreeShipping ||
          shipping.some((e) => e.total - e.tax !== 0))),
  };
}

/** Discounts on returns are already signed by Shopify; never restore shipping discounts. */
export function merchandiseEventAdjustment(
  policy: ReturnType<typeof invoicePolicy>,
  event: EventEvidence,
): number {
  if (event.lineType !== "PRODUCT") return 0;
  if (policy.activeMode === "restore_discount") return event.discount;
  if (
    policy.activeMode === "keep_discount" ||
    policy.activeMode === "manual_amount"
  )
    return 0;
  return policy.recover && event.total - event.tax === 0 ? event.discount : 0;
}
