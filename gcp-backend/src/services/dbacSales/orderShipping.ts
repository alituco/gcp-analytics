import { buildCustomerOrderReview } from "./customerOrderReview";
import {
  financialHistory,
  summarizeFinancialHistory,
} from "./financialHistory";
import { parseFilters } from "./filters";
import { salesInclusionState, salesInclusionToken } from "./salesInclusion";
import {
  initialShippingEvidence,
  shippingOverride,
  type ShippingDecision,
} from "./shippingDecision";
import {
  fingerprint,
  type Classification,
} from "../shopifyChannels/classifier";
import type { OrderRow, ItemRow, Snapshot } from "./summary";
import type { WorkbookReviewActor } from "./workbookExclusions";
import type { FiscalPeriod } from "./fiscalPeriods";

export type ShippingChoice = {
  mode: "manual" | "default";
  amount?: string;
  reason: string;
  source: string | null;
};
export function projectShippingOrder(
  order: OrderRow,
  choice: ShippingChoice,
  actor: WorkbookReviewActor,
  savedAt: string,
): OrderRow {
  const reporting = {
    ...((order.invoice_reporting as Record<string, unknown> | null) ?? {}),
  };
  if (choice.mode === "default") delete reporting.shippingDecision;
  else {
    const decision: ShippingDecision = {
      version: 1,
      orderId: order.id,
      currency: order.currency!,
      amount: choice.amount!,
      initialEvidenceHash: initialShippingEvidence(
        order,
        financialHistory(order).events,
      ).initialEvidenceHash,
      reason: choice.reason,
      source: choice.source,
      actor,
      savedAt,
    };
    reporting.shippingDecision = decision;
  }
  return { ...order, invoice_reporting: reporting };
}

export function buildOrderShipping(
  order: OrderRow,
  items: ItemRow[],
  classification: Classification,
  calendar: FiscalPeriod[],
) {
  const history = financialHistory(order);
  const shipping = shippingOverride(order, history.events);
  const included =
    salesInclusionState(order, classification).state === "included";
  const dates = [
    order.date,
    shipping.initialDate,
    ...history.events.map((event) => event.date),
    order.financial_first_event_date,
    order.financial_last_event_date,
  ]
    .filter((date): date is string => !!date)
    .sort();
  const start = dates[0],
    end = dates.at(-1)!;
  const snapshot: Snapshot = {
    orders: [order],
    items,
    fiscalPeriods: calendar,
    firstOrderDate: start,
    lastOrderDate: end,
    updatedAt: null,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[order.id, classification]]),
  };
  const totals = (from: string, through: string) => {
    const value = summarizeFinancialHistory(
      snapshot,
      parseFilters({
        start: from,
        end: through,
        dateBasis: "sales",
        workbookHistory: "true",
      }),
    ).current;
    return {
      shipping: value.shipping,
      sales:
        value.netSales === null ||
        value.shipping === null ||
        value.invoiceAdjustment == null
          ? null
          : Math.round(
              (value.netSales + value.shipping + value.invoiceAdjustment) * 100,
            ) / 100,
    };
  };
  const current = totals(start, end);
  const receipt = buildCustomerOrderReview(
    order,
    items,
    classification,
    calendar,
  );
  return {
    order: { ...receipt.order, currentSales: current.sales },
    expectedToken: fingerprint({
      evidence: salesInclusionToken(order, classification),
      calendar,
    }),
    included,
    canAdjust: history.complete && !!order.currency && !order.is_test,
    shipping: {
      mode: shipping.decision ? ("manual" as const) : ("default" as const),
      originalInitial: history.complete ? shipping.originalInitial / 100 : null,
      initialAmount: history.complete ? shipping.initialAmount / 100 : null,
      initialDate: shipping.initialDate,
      laterChanges: history.complete ? shipping.laterChanges / 100 : null,
      reportedNet: history.complete ? shipping.reportedNet / 100 : null,
      countedNet: current.shipping,
      decision: shipping.decision,
      stale: shipping.stale,
    },
    sales: current.sales,
    periods: calendar
      .filter((period) =>
        dates.some((date) => date >= period.start && date <= period.end),
      )
      .map((period) => ({
        ...period,
        ...totals(period.start, period.end),
        channel: classification.channel,
      })),
  };
}

export function buildOrderShippingPreview(
  order: OrderRow,
  items: ItemRow[],
  classification: Classification,
  calendar: FiscalPeriod[],
  choice: ShippingChoice,
) {
  const before = buildOrderShipping(order, items, classification, calendar);
  const afterOrder = projectShippingOrder(
    order,
    choice,
    { id: "preview", name: null, email: null },
    "1970-01-01T00:00:00Z",
  );
  const after = buildOrderShipping(afterOrder, items, classification, calendar);
  const impacts = before.periods.map((period) => {
    const target = after.periods.find((value) => value.key === period.key)!;
    const { shipping, sales, ...rest } = period;
    return {
      ...rest,
      beforeShipping: shipping,
      afterShipping: target.shipping,
      beforeSales: sales,
      afterSales: target.sales,
    };
  });
  return {
    expectedToken: before.expectedToken,
    previewToken: fingerprint({
      expectedToken: before.expectedToken,
      choice: {
        mode: choice.mode,
        amount: choice.mode === "manual" ? choice.amount : null,
        reason: choice.reason,
        source: choice.source,
      },
      impacts,
      sales: after.sales,
    }),
    orderId: order.id,
    included: before.included,
    shipping: { before: before.shipping, after: after.shipping },
    sales: { before: before.sales, after: after.sales },
    impacts,
  };
}
