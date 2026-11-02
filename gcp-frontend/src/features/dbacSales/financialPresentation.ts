import type { DbacOrder, DbacSalesResponse, DbacTotals } from "./types";
import { channelLabel } from "./channelMapping";
import { dashboardSales } from "./fhSalesPresentation";
import { SOURCE_LABELS } from "./utils";

export const AVERAGE_ORDER_VALUE_DESCRIPTION =
  "Initial product sales after discounts and reporting pricing adjustments, divided by orders placed. Excludes shipping, tax and later changes or reversals.";

/** Unknown activity is not a verified zero. Preserve missing evidence in totals. */
export function sumKnownValues(
  values: readonly (number | null | undefined)[],
): number | null {
  if (values.some((value) => value == null || !Number.isFinite(value)))
    return null;
  return values.reduce<number>((sum, value) => sum + (value as number), 0);
}

export function financialCoverageNotice(
  data: DbacSalesResponse,
  items = false,
): string | null {
  if (data.financialBasis !== "sales_events") return null;
  const coverage = data.coverage;
  const missing = coverage.missingFinancialOrders;
  if (coverage.financialComplete !== true) {
    const scope =
      missing == null
        ? "Some orders"
        : `${missing.toLocaleString("en-US")} ${missing === 1 ? "order has" : "orders have"}`;
    return missing === 0
      ? "Financial history is incomplete. Sales amounts and quantities remain unavailable until that history is recovered."
      : `${scope}${missing == null ? " have" : ""} missing or outdated financial history. Sales amounts and quantities remain unavailable until that history is recovered.`;
  }
  const comparisonComplete = items
    ? coverage.itemComparisonFinancialComplete
    : coverage.comparisonFinancialComplete;
  const comparisonMissing = items
    ? coverage.missingItemComparisonFinancialOrders
    : coverage.missingComparisonFinancialOrders;
  if (comparisonComplete === false) {
    const count =
      comparisonMissing == null
        ? "Some comparison orders have"
        : `${comparisonMissing.toLocaleString("en-US")} comparison ${comparisonMissing === 1 ? "order has" : "orders have"}`;
    return `${count} missing or outdated financial history. ${items ? "Last-year" : "Comparison"} amounts remain unavailable.`;
  }
  return null;
}

export function financialBreakdownRows(
  totals: DbacTotals,
): { label: string; value: number | null }[] {
  const deduction = (value: number | null) =>
    value == null ? null : value === 0 ? 0 : -value;
  return [
    { label: "Gross sales", value: totals.grossSales },
    { label: "Discounts", value: deduction(totals.discounts) },
    { label: "Sales reversals", value: deduction(totals.refunds) },
    { label: "Net sales", value: totals.netSales },
    { label: "Shipping", value: totals.shipping },
    { label: "Taxes", value: totals.tax },
    ...(totals.duties != null && totals.duties !== 0
      ? [{ label: "Duties", value: totals.duties }]
      : []),
    ...(totals.fees != null && totals.fees !== 0
      ? [{ label: "Fees", value: totals.fees }]
      : []),
    { label: "Total sales", value: totals.totalSales },
  ];
}

export type OrderMoneyColumn = {
  key:
    | "subtotal"
    | "grossSales"
    | "discounts"
    | "refunds"
    | "netSales"
    | "shipping"
    | "tax"
    | "totalSales"
    | "invoiceAdjustment"
    | "dashboardSales"
    | "invoiceSales"
    | "invoiceFreight";
  label: string;
};

export function orderMoneyColumns(
  events: boolean,
  invoiceMode = false,
): OrderMoneyColumn[] {
  const columns: OrderMoneyColumn[] = events
    ? [
        { key: "grossSales", label: "Period gross" },
        { key: "discounts", label: "Period discounts" },
        { key: "refunds", label: "Period reversals" },
        { key: "netSales", label: "Period net" },
        { key: "shipping", label: "Period shipping" },
        { key: "tax", label: "Period tax" },
        { key: "totalSales", label: "Period total" },
      ]
    : [
        { key: "subtotal", label: "Subtotal" },
        { key: "discounts", label: "Discounts" },
        { key: "shipping", label: "Shipping" },
        { key: "tax", label: "Tax" },
        { key: "totalSales", label: "Total" },
        { key: "refunds", label: "Refunded" },
      ];
  if (events && invoiceMode)
    columns.push(
      { key: "invoiceSales", label: "Invoice merchandise" },
      { key: "invoiceFreight", label: "Invoice freight" },
    );
  if (events && !invoiceMode)
    columns.push(
      { key: "invoiceAdjustment", label: "Pricing adjustment" },
      { key: "dashboardSales", label: "Sales incl. shipping" },
    );
  return columns;
}

/** Displayed sales include pricing adjustments; captured figures stay intact. */
export function orderMoneyValue(
  order: DbacOrder,
  column: OrderMoneyColumn,
): number | null {
  if (column.key === "dashboardSales") return dashboardSales(order);
  if (column.key === "invoiceAdjustment")
    return order.financialComplete === false
      ? null
      : order.invoiceAdjustment === undefined
        ? 0
        : order.invoiceAdjustment;
  return order[column.key] ?? null;
}

export function fhOrderNotice(order: DbacOrder): string {
  return order.businessChannel === "fh_roasted" && order.missingInvoiceOrders
    ? "Original merchandise price missing; no value estimated"
    : "";
}

export function invoiceOrderNotice(order: DbacOrder): string {
  return [
    order.missingInvoiceOrders ? "Invoice amount needs review" : "",
    order.missingFreightOrders ? "Invoice freight needs review" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function orderCsvRows(
  orders: DbacOrder[],
  events: boolean,
  invoiceMode = false,
  dateBasis: "invoice" | "sales" = "sales",
) {
  const columns = orderMoneyColumns(events, invoiceMode);
  return [
    [
      "Order",
      "Placed date (CT)",
      ...(dateBasis === "invoice" ? ["Reporting date", "Date evidence"] : []),
      "Order type",
      "Payment",
      "Fulfillment",
      ...columns.map((column) => column.label),
      "Quantity",
      ...(events
        ? [
            dateBasis === "invoice"
              ? "Reported in selected period"
              : "Placed in selected period",
            "Financial history",
          ]
        : []),
      ...(events && invoiceMode ? ["Invoice review"] : []),
      ...(events && !invoiceMode ? ["FH review"] : []),
      "Business category",
      "Account",
    ],
    ...orders.map((order) => [
      order.name,
      order.date,
      ...(dateBasis === "invoice"
        ? [order.reportingDate ?? order.date, order.dateBasis ?? "order"]
        : []),
      SOURCE_LABELS[order.source],
      order.paymentStatus,
      order.fulfillmentStatus,
      ...columns.map((column) => orderMoneyValue(order, column)),
      order.quantity,
      ...(events
        ? [
            order.placedInPeriod == null
              ? ""
              : order.placedInPeriod
                ? "Yes"
                : "No",
            order.financialComplete === true ? "Complete" : "Incomplete",
          ]
        : []),
      ...(events && invoiceMode ? [invoiceOrderNotice(order)] : []),
      ...(events && !invoiceMode ? [fhOrderNotice(order)] : []),
      order.businessChannel ? channelLabel(order.businessChannel) : "",
      order.accountName ?? "",
    ]),
  ];
}
