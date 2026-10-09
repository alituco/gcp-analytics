import { BUSINESS_CHANNELS } from "./filters";
import { summarize, summarizeOrders, type Snapshot } from "./summary";
import type {
  DbacBusinessChannel,
  DbacFilters,
  DbacSalesResponse,
} from "./types";

export type ReportClassification = {
  channel: DbacBusinessChannel;
  customerId?: string | null;
  customerName?: string | null;
  requireReview?: boolean;
  accountName?: string | null;
};

const LABELS: Record<DbacBusinessChannel, string> = {
  ecomm: "E-commerce",
  wholesale: "Wholesale",
  fh_roasted: "FH Roasted",
  cpg: "CPG",
  unclassified: "Unclassified",
};

// Every order has one category, including older orders with period reversals.
// Financial arithmetic stays in the existing reporting service.
export function channelSnapshot(
  snapshot: Snapshot,
  classifications: ReadonlyMap<string, ReportClassification>,
  channel?: "all" | DbacBusinessChannel,
): Snapshot {
  if (!channel || channel === "all") return snapshot;
  const orders = snapshot.orders.filter(
    (order) =>
      (classifications.get(order.id)?.channel ?? "unclassified") === channel,
  );
  const ids = new Set(orders.map((order) => order.id));
  return {
    ...snapshot,
    orders,
    items: snapshot.items.filter((item) => ids.has(item.order_id)),
  };
}

export function summarizeChannels(
  snapshot: Snapshot,
  filters: DbacFilters,
  classifications: ReadonlyMap<string, ReportClassification>,
): DbacSalesResponse {
  const all = summarize(snapshot, filters);
  const response =
    !filters.businessChannel || filters.businessChannel === "all"
      ? all
      : summarize(
          channelSnapshot(snapshot, classifications, filters.businessChannel),
          filters,
        );
  const share = (value: number | null, total: number | null | undefined) =>
    value !== null && total != null && total > 0 ? value / total : null;
  const channels = BUSINESS_CHANNELS.map((channel) => {
    const summary = summarize(
      channelSnapshot(snapshot, classifications, channel),
      filters,
    );
    return {
      channel,
      label: LABELS[channel],
      orders: summary.current.orders,
      grossSales: summary.current.grossSales,
      discounts: summary.current.discounts,
      refunds: summary.current.refunds,
      netSales: summary.current.netSales,
      shipping: summary.current.shipping,
      invoiceSales: summary.current.invoiceSales,
      invoiceFreight: summary.current.invoiceFreight,
      invoiceAdjustment: summary.current.invoiceAdjustment,
      missingInvoiceOrders: summary.current.missingInvoiceOrders,
      missingFreightOrders: summary.current.missingFreightOrders,
      aov: summary.current.aov,
      share: share(summary.current.netSales, all.current.netSales),
      comparisonNetSales: summary.comparison?.netSales ?? null,
      comparisonShipping: summary.comparison?.shipping ?? null,
      comparisonInvoiceSales: summary.comparison?.invoiceSales ?? null,
      comparisonInvoiceAdjustment:
        summary.comparison?.invoiceAdjustment ?? null,
      comparisonMissingInvoiceOrders: summary.comparison?.missingInvoiceOrders,
      comparisonInvoiceFreight: summary.comparison?.invoiceFreight ?? null,
      comparisonShare: share(
        summary.comparison?.netSales ?? null,
        all.comparison?.netSales,
      ),
      series: summary.series.map((point) => ({
        date: point.date,
        comparisonDate: point.comparisonDate,
        netSales: point.netSales,
        shipping: point.shipping ?? null,
        invoiceSales: point.invoiceSales ?? null,
        invoiceAdjustment: point.invoiceAdjustment ?? null,
        missingInvoiceOrders: point.missingInvoiceOrders,
        invoiceFreight: point.invoiceFreight ?? null,
        comparisonNetSales: point.comparisonNetSales,
        comparisonShipping: point.comparisonShipping ?? null,
        comparisonInvoiceSales: point.comparisonInvoiceSales ?? null,
        comparisonInvoiceAdjustment: point.comparisonInvoiceAdjustment ?? null,
        comparisonMissingInvoiceOrders: point.comparisonMissingInvoiceOrders,
        comparisonInvoiceFreight: point.comparisonInvoiceFreight ?? null,
      })),
    };
  });
  return {
    ...response,
    channels,
    capabilities: { ...response.capabilities, channelMapping: true },
  };
}

export function summarizeChannelOrders(
  snapshot: Snapshot,
  filters: DbacFilters,
  classifications: ReadonlyMap<string, ReportClassification>,
  page: number,
  pageSize: number,
  query: string,
) {
  const response = summarizeOrders(
    channelSnapshot(snapshot, classifications, filters.businessChannel),
    filters,
    page,
    pageSize,
    query,
  );
  return {
    ...response,
    orders: response.orders.map((order) => ({
      ...order,
      businessChannel: classifications.get(order.id)?.channel ?? "unclassified",
      accountName: classifications.get(order.id)?.accountName ?? null,
    })),
  };
}
