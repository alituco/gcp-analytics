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
  const channelSummaries = BUSINESS_CHANNELS.map((channel) => ({
    channel,
    summary: summarize(
      channelSnapshot(snapshot, classifications, channel),
      filters,
    ),
  }));
  const response =
    !filters.businessChannel || filters.businessChannel === "all"
      ? all
      : channelSummaries.find(
          ({ channel }) => channel === filters.businessChannel,
        )!.summary;
  const share = (value: number | null, total: number | null | undefined) =>
    value !== null && total != null && total > 0 ? value / total : null;
  const channels = channelSummaries.map(({ channel, summary }) => {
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
      invoiceAdjustmentAdded: summary.current.invoiceAdjustmentAdded,
      invoiceAdjustmentReversed: summary.current.invoiceAdjustmentReversed,
      missingInvoiceOrders: summary.current.missingInvoiceOrders,
      missingFreightOrders: summary.current.missingFreightOrders,
      aov: summary.current.aov,
      share: share(summary.current.netSales, all.current.netSales),
      comparisonNetSales: summary.comparison?.netSales ?? null,
      comparisonShipping: summary.comparison?.shipping ?? null,
      comparisonInvoiceSales: summary.comparison?.invoiceSales ?? null,
      comparisonInvoiceAdjustment:
        summary.comparison?.invoiceAdjustment ?? null,
      comparisonInvoiceAdjustmentAdded:
        summary.financialBasis === "sales_events"
          ? (summary.comparison?.invoiceAdjustmentAdded ?? null)
          : undefined,
      comparisonInvoiceAdjustmentReversed:
        summary.financialBasis === "sales_events"
          ? (summary.comparison?.invoiceAdjustmentReversed ?? null)
          : undefined,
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
  const itemChannels = channelSummaries.map(({ channel, summary }) => {
    const currentCovered =
      !!summary.coverage.firstOrderDate &&
      !!summary.coverage.lastOrderDate &&
      summary.coverage.firstOrderDate <= filters.start &&
      summary.coverage.lastOrderDate >= filters.end;
    const currentComplete = summary.coverage.financialComplete !== false;
    // All channel amounts share the response's currency. An empty channel can
    // report a known zero, but missing or mixed currencies cannot become zero.
    const moneyAvailable =
      response.currency !== null &&
      (summary.currency === response.currency ||
        (summary.currency === null &&
          summary.current.netSales === 0 &&
          summary.capabilities.itemNetSales));
    return {
      channel,
      items: new Map(summary.items.map((item) => [item.id, item])),
      moneyAvailable,
      absentQuantity:
        currentCovered && currentComplete && summary.current.quantity !== null
          ? 0
          : null,
      absentNetSales:
        currentCovered &&
        currentComplete &&
        moneyAvailable &&
        summary.capabilities.itemNetSales &&
        summary.current.netSales !== null
          ? 0
          : null,
      absentComparisonQuantity:
        summary.coverage.itemComparisonAvailable &&
        summary.items.every((item) => item.comparisonQuantity !== null)
          ? 0
          : null,
      absentComparisonNetSales:
        summary.coverage.itemComparisonAvailable &&
        moneyAvailable &&
        summary.items.every((item) => item.comparisonNetSales !== null)
          ? 0
          : null,
    };
  });
  return {
    ...response,
    items: response.items.map((item) => ({
      ...item,
      channels: itemChannels.map((split) => {
        const value = split.items.get(item.id);
        return {
          channel: split.channel,
          quantity: value ? value.quantity : split.absentQuantity,
          netSales: split.moneyAvailable
            ? value
              ? value.netSales
              : split.absentNetSales
            : null,
          comparisonQuantity: value
            ? value.comparisonQuantity
            : split.absentComparisonQuantity,
          comparisonNetSales: split.moneyAvailable
            ? value
              ? value.comparisonNetSales
              : split.absentComparisonNetSales
            : null,
        };
      }),
    })),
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
