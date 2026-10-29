import {
  financialHistory,
  summarizeFinancialHistory,
} from "./financialHistory";
import { parseFilters } from "./filters";
import { invoicePolicy } from "./invoiceValues";
import {
  historicalWorkbookFlag,
  workbookReviewState,
  workbookReviewToken,
} from "./workbookExclusions";
import type { ReportClassification } from "./channelReporting";
import type { FiscalPeriod } from "./fiscalPeriods";
import type { OrderRow, ItemRow, Snapshot } from "./summary";

export function canIncludeWorkbookOrder(
  order: OrderRow,
  classification: ReportClassification | undefined,
): boolean {
  const flag = historicalWorkbookFlag(order);
  return (
    !!flag &&
    financialHistory(order).complete &&
    !!order.currency &&
    !order.is_test &&
    classification?.customerId === flag.customerId &&
    !classification.requireReview &&
    ["wholesale", "fh_roasted", "cpg"].includes(classification.channel)
  );
}

export function buildWorkbookReview(
  order: OrderRow,
  items: ItemRow[],
  classification: ReportClassification | undefined,
  calendar: FiscalPeriod[],
) {
  const flag = historicalWorkbookFlag(order);
  if (!flag)
    throw new Error("This order has no valid historical workbook flag.");
  const state = workbookReviewState(order, classification),
    h = financialHistory(order);
  const dates = [
    order.date,
    ...h.events.map((e) => e.date),
    order.financial_first_event_date,
    order.financial_last_event_date,
  ]
    .filter((d): d is string => !!d)
    .sort();
  const start = dates[0],
    end = dates.at(-1)!;
  const included: OrderRow = {
    ...order,
    invoice_reporting: {
      ...((order.invoice_reporting as Record<string, unknown> | null) ?? {}),
      workbookExclusion: undefined,
      workbookReview: undefined,
      salesInclusion: undefined,
    },
  };
  const classifications = new Map(
    classification ? [[order.id, classification]] : [],
  );
  const snapshot: Snapshot = {
    orders: [included],
    items,
    firstOrderDate: start,
    lastOrderDate: end,
    updatedAt: null,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
  };
  const totals = (from: string, through: string) =>
    summarizeFinancialHistory(
      snapshot,
      parseFilters({ start: from, end: through, workbookHistory: "true" }),
    ).current;
  const raw = totals(start, end);
  const sales = (value: typeof raw) =>
    value.netSales === null ||
    value.shipping === null ||
    value.invoiceAdjustment == null
      ? null
      : Math.round(
          (value.netSales + value.shipping + value.invoiceAdjustment) * 100,
        ) / 100;
  const policy = invoicePolicy(
    order,
    h.events,
    classification?.channel === "fh_roasted",
  );
  const initial = h.events.filter(
    (e) =>
      e.reason === "ORDER" && e.action === "ORDER" && e.lineType === "PRODUCT",
  );
  const originalNet = initial.reduce((sum, e) => sum + e.total - e.tax, 0),
    originalDiscount = initial.reduce((sum, e) => sum + e.discount, 0);
  const byId = new Map(items.map((item) => [item.line_id, item]));
  const lines = new Map<
    string,
    {
      id: string;
      title: string;
      quantity: number | null;
      gross: number;
      discount: number;
      net: number;
    }
  >();
  for (const e of initial) {
    const id = e.lineId ?? e.id,
      item = e.lineId ? byId.get(e.lineId) : undefined;
    const value = lines.get(id) ?? {
      id,
      title: item
        ? [item.title ?? "Item", item.variant_title].filter(Boolean).join(" · ")
        : "Item details unavailable",
      quantity: 0,
      gross: 0,
      discount: 0,
      net: 0,
    };
    value.quantity =
      value.quantity === null || e.quantity === null
        ? null
        : value.quantity + e.quantity;
    value.net += e.total - e.tax;
    value.discount += e.discount;
    value.gross += e.total - e.tax + e.discount;
    lines.set(id, value);
  }
  const impacts = calendar
    .filter(
      (p) =>
        (order.date >= p.start && order.date <= p.end) ||
        h.events.some((e) => e.date >= p.start && e.date <= p.end) ||
        (!h.complete && start <= p.end && end >= p.start),
    )
    .map((p) => {
      const value = totals(p.start, p.end),
        include = sales(value);
      return {
        ...p,
        current: state.state === "included" ? include : 0,
        include,
        exclude: 0 as const,
        orders: value.orders,
        currentOrders: state.state === "included" ? value.orders : 0,
        grossSales: value.grossSales,
        discounts: value.discounts,
        reversals: value.refunds,
        initialMerchandise: h.complete
          ? value.orders
            ? originalNet / 100
            : 0
          : null,
      };
    });
  return {
    order: {
      id: order.id,
      number: order.name ?? order.id,
      date: order.date,
      customer:
        classification?.customerName?.trim() ||
        classification?.accountName?.trim() ||
        "Unknown customer",
      customerId: classification?.customerId ?? flag.customerId,
      accountName: classification?.accountName ?? null,
      channel: classification?.channel ?? flag.channel,
      currency: order.currency,
      shopifyUrl: `https://admin.shopify.com/store/dunn-brothers-coffee/orders/${order.id}`,
      paymentStatus: order.payment_status,
      fulfillmentStatus: order.fulfillment_status,
      cancelledAt: order.cancelled_at ?? null,
      financialComplete: h.complete,
      missingPrice: policy.missingMerchandise,
      originalMerchandise:
        h.complete && !policy.needsMerchandise
          ? (originalNet + originalDiscount) / 100
          : null,
      originalDiscount: h.complete ? originalDiscount / 100 : null,
      originalNet: h.complete ? originalNet / 100 : null,
      netMerchandise: raw.netSales,
      shipping: raw.shipping,
      tax: raw.tax,
      grossSales: raw.grossSales,
      discounts: raw.discounts,
      reversals: raw.refunds,
      currentAdjustment: raw.invoiceAdjustment ?? null,
      currentSales: state.state === "included" ? sales(raw) : 0,
      items: [...lines.values()].map((item) => ({
        ...item,
        gross: item.gross / 100,
        discount: item.discount / 100,
        net: item.net / 100,
      })),
    },
    ...state,
    defaultMode: "exclude" as const,
    expectedToken: workbookReviewToken(order, classification),
    canInclude:
      !state.activeManualOverride &&
      canIncludeWorkbookOrder(order, classification),
    impacts,
  };
}
