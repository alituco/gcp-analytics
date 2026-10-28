import { buildCustomerOrderReview } from "./customerOrderReview";
import {
  financialHistory,
  summarizeFinancialHistory,
} from "./financialHistory";
import { BUSINESS_CHANNELS, BRAND, SHOP_DOMAIN, parseFilters } from "./filters";
import { salesInclusionState, salesInclusionToken } from "./salesInclusion";
import {
  salesInclusionDecision,
  type SalesInclusionDecision,
} from "./salesInclusionDecision";
import {
  classify,
  fingerprint,
  type Evidence,
  type State,
  type Channel,
} from "../shopifyChannels/classifier";
import type { FiscalPeriod } from "./fiscalPeriods";
import type { OrderRow, ItemRow, Snapshot } from "./summary";
import type { WorkbookReviewActor } from "./workbookExclusions";

export const ORDER_ROUTING_CHANNELS = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
] as const;
export type OrderRoutingChannel = (typeof ORDER_ROUTING_CHANNELS)[number];
export type OrderRoutingChoice = {
  mode: "customer" | "channel" | "exclude" | "restore";
  channel?: OrderRoutingChannel;
};
const previewActor: WorkbookReviewActor = {
  id: "preview",
  name: null,
  email: null,
};

/** Project only this order's override and explicit inclusion; all other evidence is retained. */
export function projectOrderRouting(
  order: OrderRow,
  evidence: Evidence,
  state: State,
  choice: OrderRoutingChoice,
  actor = previewActor,
  reason = "Preview order routing",
  savedAt = "1970-01-01T00:00:00.000Z",
) {
  const overrides = new Map(state.overrides);
  const reporting = {
    ...((order.invoice_reporting as Record<string, unknown> | null) ?? {}),
  };
  if (choice.mode === "customer" || choice.mode === "restore") {
    if (choice.mode === "customer") overrides.delete(order.id);
    delete reporting.salesInclusion;
  } else {
    if (choice.mode === "channel")
      overrides.set(order.id, {
        orderId: order.id,
        accountId: null,
        channel: choice.channel!,
      });
    const decision: SalesInclusionDecision = {
      version: 1,
      brand: BRAND,
      shopDomain: SHOP_DOMAIN,
      orderId: order.id,
      mode: choice.mode === "exclude" ? "exclude" : "include",
      actor,
      reason,
      savedAt,
    };
    reporting.salesInclusion = decision;
  }
  const classification = classify(evidence, { ...state, overrides });
  return {
    order: { ...order, invoice_reporting: reporting },
    classification,
    override: overrides.get(order.id) ?? null,
  };
}

export function customerOrderRoutingToken(
  order: OrderRow,
  evidence: Evidence,
  state: State,
  calendar: FiscalPeriod[],
) {
  const inherited = projectOrderRouting(order, evidence, state, {
    mode: "customer",
  });
  return fingerprint({
    revision: state.revision,
    current: salesInclusionToken(order, classify(evidence, state)),
    inherited: salesInclusionToken(inherited.order, inherited.classification),
    override: state.overrides.get(order.id) ?? null,
    calendar,
  });
}

export type RoutingImpact = FiscalPeriod & {
  channels: {
    channel: Channel;
    before: number | null;
    after: number | null;
    beforeOrders: number;
    afterOrders: number;
  }[];
  totalBefore: number | null;
  totalAfter: number | null;
};
export type RoutingScenario = {
  channel: Channel;
  included: boolean;
  sales: number | null;
  impacts: RoutingImpact[];
};

export function buildCustomerOrderRouting(
  order: OrderRow,
  items: ItemRow[],
  evidence: Evidence,
  state: State,
  calendar: FiscalPeriod[],
) {
  const current = {
    order,
    classification: classify(evidence, state),
    override: state.overrides.get(order.id) ?? null,
  };
  const inherited = projectOrderRouting(order, evidence, state, {
    mode: "customer",
  });
  const history = financialHistory(order);
  const dates = [
    order.date,
    ...history.events.map((event) => event.date),
    order.financial_first_event_date,
    order.financial_last_event_date,
  ]
    .filter((date): date is string => !!date)
    .sort();
  const start = dates[0],
    end = dates.at(-1)!;
  const periods = calendar.filter(
    (period) =>
      dates.some((date) => date >= period.start && date <= period.end) ||
      (!history.complete && start <= period.end && end >= period.start),
  );
  const total = (projection: typeof current, from: string, through: string) => {
    const snapshot: Snapshot = {
      orders: [projection.order],
      items,
      firstOrderDate: start,
      lastOrderDate: end,
      updatedAt: null,
      sourceFiltering: false,
      metadataVersioned: false,
      financialAccounting: true,
      fiscalPeriods: calendar,
      invoiceReportingAvailable: true,
      invoiceChannels: new Map([[order.id, projection.classification]]),
    };
    const value = summarizeFinancialHistory(
      snapshot,
      parseFilters({
        start: from,
        end: through,
        dateBasis: "sales",
        workbookHistory: "true",
      }),
    ).current;
    const sales =
      value.netSales === null ||
      value.shipping === null ||
      value.invoiceAdjustment == null
        ? null
        : Math.round(
            (value.netSales + value.shipping + value.invoiceAdjustment) * 100,
          ) / 100;
    return { sales, orders: value.orders };
  };
  const beforeTotal = total(current, start, end);
  const beforePeriods = new Map(
    periods.map((period) => [
      period.key,
      total(current, period.start, period.end),
    ]),
  );
  const scenario = (projection: typeof current): RoutingScenario => ({
    channel: projection.classification.channel,
    included:
      salesInclusionState(projection.order, projection.classification).state ===
      "included",
    sales: total(projection, start, end).sales,
    impacts: periods.map((period) => {
      const before = beforePeriods.get(period.key)!;
      const after = total(projection, period.start, period.end);
      return {
        ...period,
        channels: BUSINESS_CHANNELS.filter(
          (channel) =>
            channel === current.classification.channel ||
            channel === projection.classification.channel,
        ).map((channel) => ({
          channel,
          before: channel === current.classification.channel ? before.sales : 0,
          after:
            channel === projection.classification.channel ? after.sales : 0,
          beforeOrders:
            channel === current.classification.channel ? before.orders : 0,
          afterOrders:
            channel === projection.classification.channel ? after.orders : 0,
        })),
        totalBefore: before.sales,
        totalAfter: after.sales,
      };
    }),
  });
  const scenarios = {
    customer: scenario(inherited),
    exclude: scenario(
      projectOrderRouting(order, evidence, state, { mode: "exclude" }),
    ),
    restore: scenario(
      projectOrderRouting(order, evidence, state, { mode: "restore" }),
    ),
    ecomm: scenario(
      projectOrderRouting(order, evidence, state, {
        mode: "channel",
        channel: "ecomm",
      }),
    ),
    wholesale: scenario(
      projectOrderRouting(order, evidence, state, {
        mode: "channel",
        channel: "wholesale",
      }),
    ),
    fh_roasted: scenario(
      projectOrderRouting(order, evidence, state, {
        mode: "channel",
        channel: "fh_roasted",
      }),
    ),
    cpg: scenario(
      projectOrderRouting(order, evidence, state, {
        mode: "channel",
        channel: "cpg",
      }),
    ),
  };
  const receipt = buildCustomerOrderReview(
    order,
    items,
    current.classification,
    calendar,
  );
  return {
    ...receipt,
    order: { ...receipt.order, currentSales: beforeTotal.sales },
    expectedToken: customerOrderRoutingToken(order, evidence, state, calendar),
    routing: {
      mode:
        salesInclusionDecision(order)?.mode === "exclude"
          ? ("exclude" as const)
          : current.override
            ? ("channel" as const)
            : ("customer" as const),
      channel: current.override?.channel ?? null,
      inherited: {
        channel: inherited.classification.channel,
        accountName: inherited.classification.accountName,
        customerName: inherited.classification.customerName,
        customerMapping: !!inherited.classification.customerMapping,
        method: inherited.classification.method,
      },
      scenarios,
    },
  };
}
