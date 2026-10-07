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

type EventEvidence = {
  reason: string;
  action: string;
  lineType: string;
  total: number;
  tax: number;
  discount: number;
  quantity: number | null;
};

export function invoicePolicy(
  order: OrderRow,
  events: EventEvidence[],
  isFh: boolean,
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
  return {
    recover: isFh && allFree && originalDiscount > 0,
    missingMerchandise:
      isFh &&
      allFree &&
      originalDiscount === 0 &&
      initial.some((e) => (e.quantity ?? 0) > 0),
    record: isFh ? invoiceRecord(order) : null,
    // A real shipping sale/return establishes a net amount; a discounted list
    // shipping rate is not an external invoice charge or proof of free freight.
    capturedFreight:
      !isFh ||
      (!hasFreightEvidence &&
        events.some((e) => e.lineType === "SHIPPING" && e.total - e.tax !== 0)),
  };
}
