import type { OrderRow } from "./summary";

export type InvoiceDateEvidence = {
  version: 1;
  orderId: string;
  date: string;
  basis: "invoice" | "planned" | "entered";
  source: string;
  sourceRow: number;
};

export function invoiceDateEvidence(
  order: OrderRow,
): InvoiceDateEvidence | null {
  const record = order.invoice_reporting as {
    dateEvidence?: Partial<InvoiceDateEvidence>;
  } | null;
  const value = record?.dateEvidence;
  if (
    !value ||
    value.version !== 1 ||
    value.orderId !== order.id ||
    typeof value.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
    !Number.isFinite(Date.parse(value.date)) ||
    new Date(value.date).toISOString().slice(0, 10) !== value.date ||
    !["invoice", "planned", "entered"].includes(value.basis ?? "") ||
    typeof value.source !== "string" ||
    !value.source ||
    !Number.isSafeInteger(value.sourceRow) ||
    Number(value.sourceRow) < 2
  )
    return null;
  return value as InvoiceDateEvidence;
}

export function reportingDate(
  order: OrderRow,
  basis?: "invoice" | "sales",
): string {
  return basis === "invoice"
    ? (invoiceDateEvidence(order)?.date ?? order.date)
    : order.date;
}
