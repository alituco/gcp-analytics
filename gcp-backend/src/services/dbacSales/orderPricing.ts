import { createHash } from "node:crypto";
import { financialHistory } from "./financialHistory";
import {
  summarizeChannelOrders,
  type ReportClassification,
} from "./channelReporting";
import { BUSINESS_CHANNELS } from "./filters";
import {
  invoiceFinancialHash,
  invoicePolicy,
  merchandiseEventAdjustment,
  orderPricingDecision,
  canResolveMerchandise,
} from "./invoiceValues";
import type { OrderRow, Snapshot } from "./summary";
import type { DbacFilters } from "./types";
import { reportingEvidence } from "./reportingEvidence";
import { shippingOverride } from "./shippingDecision";

export function orderPricingToken(
  order: OrderRow,
  classification?: ReportClassification,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        financial: invoiceFinancialHash(order),
        reporting: reportingEvidence(order),
        channel: classification?.channel,
        customer: classification?.customerId,
      }),
    )
    .digest("hex");
}

export function defaultPricingOrder(order: OrderRow): OrderRow {
  const reporting = {
    ...((order.invoice_reporting as Record<string, unknown> | null) ?? {}),
  };
  delete reporting.pricingDecision;
  delete reporting.merchandiseResolution;
  return { ...order, invoice_reporting: reporting };
}

const money = (amount: number) => Math.round(amount) / 100;
const round = (amount: number) => Math.round(amount * 100) / 100;
const within = (date: string, filters: DbacFilters) =>
  date >= filters.start && date <= filters.end;

export function buildOrderPricingReview(
  snapshot: Snapshot,
  classifications: ReadonlyMap<string, ReportClassification>,
  filters: DbacFilters,
  includeReceipts = true,
) {
  // Reuse report eligibility, including workbook exclusions and payment/source filters.
  const rows = summarizeChannelOrders(
    snapshot,
    { ...filters, businessChannel: "all", dateBasis: "sales" },
    classifications,
    1,
    100000,
    "",
  ).orders;
  const originals = new Map(snapshot.orders.map((o) => [o.id, o]));
  const lines = new Map(
    snapshot.items.map((item) => [`${item.order_id}:${item.line_id}`, item]),
  );
  const contribution = (row: (typeof rows)[number]) =>
    row.netSales === null ||
    row.shipping === null ||
    row.invoiceAdjustment == null
      ? null
      : round(row.netSales + row.shipping + row.invoiceAdjustment);
  const sum = (selected: typeof rows): number | null =>
    selected.some((row) => contribution(row) === null || !row.currency) ||
    new Set(selected.map((row) => row.currency)).size > 1
      ? null
      : round(selected.reduce((total, row) => total + contribution(row)!, 0));
  const orders = rows.flatMap((row) => {
    const order = originals.get(row.id)!,
      h = financialHistory(order);
    const c = classifications.get(order.id);
    const isFh = c?.channel === "fh_roasted";
    const shipping = shippingOverride(order, h.events);
    const policy = invoicePolicy(order, h.events, isFh, !!shipping.decision);
    const defaults = invoicePolicy(
      defaultPricingOrder(order),
      h.events,
      isFh,
      !!shipping.decision,
    );
    const raw = order.invoice_reporting as Record<string, unknown> | null;
    const saved = orderPricingDecision(order);
    const hasSaved = !!(raw?.pricingDecision || raw?.merchandiseResolution);
    if (
      !hasSaved &&
      !defaults.needsMerchandise &&
      !h.events.some((e) => e.lineType === "PRODUCT" && e.discount !== 0) &&
      !(!h.complete && Number(order.discounts) > 0)
    )
      return [];
    const initial = includeReceipts
      ? h.events.filter(
          (e) =>
            e.reason === "ORDER" &&
            e.action === "ORDER" &&
            e.lineType === "PRODUCT",
        )
      : [];
    const hasChanges =
      includeReceipts &&
      h.events.some(
        (e) =>
          e.lineType === "PRODUCT" &&
          (e.reason !== "ORDER" || e.action !== "ORDER"),
      );
    const manualDate = defaults.merchandiseDate ?? null;
    const byDate = new Map<
      string,
      {
        base: number;
        adjustment: number;
        defaultAdjustment: number;
        restore: number;
      }
    >();
    for (const event of includeReceipts ? h.events : []) {
      const point = byDate.get(event.date) ?? {
        base: 0,
        adjustment: 0,
        defaultAdjustment: 0,
        restore: 0,
      };
      if (["PRODUCT", "ADJUSTMENT", "SHIPPING"].includes(event.lineType))
        point.base += event.total - event.tax;
      point.adjustment += merchandiseEventAdjustment(policy, event);
      point.defaultAdjustment += merchandiseEventAdjustment(defaults, event);
      if (event.lineType === "PRODUCT") point.restore += event.discount;
      byDate.set(event.date, point);
    }
    if (includeReceipts && shipping.adjustment !== 0) {
      const point = byDate.get(shipping.initialDate) ?? {
        base: 0,
        adjustment: 0,
        defaultAdjustment: 0,
        restore: 0,
      };
      point.base += shipping.adjustment;
      byDate.set(shipping.initialDate, point);
    }
    if (policy.merchandiseResolution && manualDate && byDate.has(manualDate))
      byDate.get(manualDate)!.adjustment += Math.round(
        Number(policy.merchandiseResolution.amount) * 100,
      );
    const impactDates = [...byDate]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, p]) => ({
        date,
        channel: c?.channel ?? "unclassified",
        current: money(p.base + p.adjustment),
        default: money(p.base + p.defaultAdjustment),
        keep_discount:
          defaults.needsMerchandise && date === manualDate
            ? null
            : money(p.base),
        restore_discount:
          defaults.needsMerchandise && date === manualDate
            ? null
            : money(p.base + p.restore),
      }));
    const option = (mode: "default" | "keep_discount" | "restore_discount") => {
      const points = impactDates.filter((p) => within(p.date, filters));
      return !h.complete || points.some((p) => p[mode] === null)
        ? null
        : round(points.reduce((total, p) => total + p[mode]!, 0));
    };
    const items = new Map<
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
      const id = e.lineId ?? e.id;
      const line = lines.get(`${order.id}:${e.lineId}`);
      const value = items.get(id) ?? {
        id,
        title: line
          ? [line.title ?? "Item", line.variant_title]
              .filter(Boolean)
              .join(" · ")
          : "Item details unavailable",
        quantity: 0,
        gross: 0,
        discount: 0,
        net: 0,
      };
      value.quantity =
        e.quantity === null || value.quantity === null
          ? null
          : value.quantity + e.quantity;
      value.net += e.total - e.tax;
      value.discount += e.discount;
      value.gross += e.total - e.tax + e.discount;
      items.set(id, value);
    }
    const originalNet = initial.reduce(
        (total, e) => total + e.total - e.tax,
        0,
      ),
      originalDiscount = initial.reduce((total, e) => total + e.discount, 0);
    const resolved = policy.merchandiseResolution;
    const invoiceAdjustmentReversalEvents =
      row.invoiceAdjustmentReversed == null
        ? null
        : (includeReceipts ? h.events : []).flatMap((event) => {
            const amount = merchandiseEventAdjustment(policy, event);
            if (amount >= 0 || !within(event.date, filters)) return [];
            const line = lines.get(`${order.id}:${event.lineId}`);
            return [
              {
                saleId: event.id,
                date: event.date,
                amount: money(-amount),
                action: event.action,
                reason: event.reason,
                quantity: event.quantity,
                title: line
                  ? [line.title ?? "Item", line.variant_title]
                      .filter(Boolean)
                      .join(" · ")
                  : "Item details unavailable",
              },
            ];
          });
    return [
      {
        id: row.id,
        number: row.name,
        date: row.date,
        cancelledAt: order.cancelled_at ?? null,
        paymentStatus: order.payment_status ?? null,
        fulfillmentStatus: order.fulfillment_status ?? null,
        customer:
          c?.customerName?.trim() ||
          c?.accountName?.trim() ||
          "Unknown customer",
        customerId: c?.customerId ?? null,
        accountName: c?.accountName ?? null,
        channel: c?.channel ?? "unclassified",
        currency: row.currency,
        shopifyUrl: `https://admin.shopify.com/store/dunn-brothers-coffee/orders/${row.id}`,
        expectedToken: orderPricingToken(order, c),
        financialComplete: h.complete,
        missingPrice: policy.missingMerchandise,
        needsOriginalPrice: defaults.needsMerchandise,
        hasChanges,
        canEdit:
          h.complete &&
          (!defaults.needsMerchandise || canResolveMerchandise(h.events)),
        defaultMode: defaults.needsMerchandise
          ? ("manual_amount" as const)
          : defaults.recover
            ? ("restore_discount" as const)
            : ("keep_discount" as const),
        activeMode: resolved ? ("manual_amount" as const) : policy.activeMode,
        savedSource: saved?.source ?? resolved?.source ?? null,
        pricingStale:
          hasSaved && !(saved && policy.activeMode !== "default") && !resolved,
        originalMerchandise:
          !h.complete || defaults.needsMerchandise
            ? null
            : money(originalNet + originalDiscount),
        originalDiscount: h.complete ? money(originalDiscount) : null,
        originalNet: h.complete ? money(originalNet) : null,
        netMerchandise: row.netSales,
        shipping: row.shipping,
        tax: row.tax,
        grossSales: row.grossSales,
        discounts: row.discounts,
        reversals: row.refunds,
        currentAdjustment: row.invoiceAdjustment ?? null,
        invoiceAdjustmentAdded: row.invoiceAdjustmentAdded,
        invoiceAdjustmentReversed: row.invoiceAdjustmentReversed,
        invoiceAdjustmentReversalEvents,
        currentSales: contribution(row),
        options: {
          default: option("default"),
          keep_discount: option("keep_discount"),
          restore_discount: option("restore_discount"),
        },
        manualAmount: resolved?.amount ?? null,
        manualDate,
        manualAppliesInPeriod:
          manualDate !== null && within(manualDate, filters),
        items: [...items.values()].map((item) => ({
          ...item,
          gross: money(item.gross),
          discount: money(item.discount),
          net: money(item.net),
        })),
        impactDates,
      },
    ];
  });
  const channelSales = Object.fromEntries(
    BUSINESS_CHANNELS.map((channel) => [
      channel,
      sum(rows.filter((row) => row.businessChannel === channel)),
    ]),
  );
  return { filters, periodSales: sum(rows), channelSales, orders };
}

// Summary amounts still use every eligible order in the period. Receipts and
// save tokens are fetched separately for the selected order, never from a cache.
export function buildOrderPricingList(
  snapshot: Snapshot,
  classifications: ReadonlyMap<string, ReportClassification>,
  filters: DbacFilters,
) {
  const result = buildOrderPricingReview(
    snapshot,
    classifications,
    filters,
    false,
  );
  return {
    ...result,
    orders: result.orders.map((order) => ({
      id: order.id,
      number: order.number,
      date: order.date,
      customer: order.customer,
      customerId: order.customerId,
      accountName: order.accountName,
      channel: order.channel,
      currency: order.currency,
      financialComplete: order.financialComplete,
      missingPrice: order.missingPrice,
      needsOriginalPrice: order.needsOriginalPrice,
      pricingStale: order.pricingStale,
      activeMode: order.activeMode,
      defaultMode: order.defaultMode,
      currentSales: order.currentSales,
      invoiceAdjustmentAdded: order.invoiceAdjustmentAdded,
      invoiceAdjustmentReversed: order.invoiceAdjustmentReversed,
    })),
  };
}
