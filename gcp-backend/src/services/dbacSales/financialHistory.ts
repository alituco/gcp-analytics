import {
  BRAND,
  SHOP_DOMAIN,
  TIMEZONE,
  REPORTING_HISTORY_START,
  comparisonPeriod,
  dates,
} from "./filters";
import {
  cents,
  payment,
  source,
  type OrderRow,
  type ItemRow,
  type Snapshot,
} from "./summary";
import type {
  DbacFilters,
  DbacItem,
  DbacOrder,
  DbacOrdersResponse,
  DbacSalesResponse,
  DbacSourceSummary,
  DbacTotals,
} from "./types";

import { invoicePolicy, merchandiseEventAdjustment } from "./invoiceValues";
import { invoiceDateEvidence, reportingDate } from "./reportingDates";
import { salesOrderIncluded } from "./salesInclusion";
import { shippingOverride } from "./shippingDecision";

type Period = { start: string; end: string };
type Event = {
  id: string;
  agreementId: string;
  date: string;
  reason: string;
  action: string;
  lineType: string;
  lineId: string | null;
  quantity: number | null;
  currency: string;
  total: number;
  discount: number;
  tax: number;
};
type History = { complete: boolean; events: Event[] };
type Context = {
  dateBasis?: "invoice" | "sales";
  snapshot: Snapshot;
  orders: OrderRow[];
  histories: Map<string, History>;
  lines: Map<string, ItemRow>;
  currency: string | null;
  moneyAvailable: boolean;
  invoicePolicies: Map<string, ReturnType<typeof invoicePolicy>>;
  shippingPolicies: Map<string, ReturnType<typeof shippingOverride>>;
};
type Contribution = {
  order: OrderRow;
  event: Event;
};
type PeriodData = {
  placed: OrderRow[];
  activity: OrderRow[];
  missing: OrderRow[];
  events: Contribution[];
  totals: DbacTotals;
};
const dateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function instant(value: unknown): number | null {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d(?::?\d\d)?)$/i.test(value))
    return null;
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : null;
}
function eventDate(value: unknown): string {
  const time = instant(value);
  if (time === null) throw new Error("Financial event has no valid timestamp.");
  const parts = dateFormat.formatToParts(new Date(time));
  const part = (type: string) =>
    parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid financial history.");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value)
    throw new Error("Missing financial evidence.");
  return value;
}
function amount(value: unknown): number {
  if (typeof value !== "string")
    throw new Error("Financial money must be a decimal string.");
  const result = cents(value);
  if (result === null) throw new Error("Missing financial amount.");
  return result;
}
/** A malformed, partial or older-parent capture is unknown, never an empty ledger. */
export function financialHistory(order: OrderRow): History {
  try {
    const h = record(order.financial_history);
    const parent = instant(order.updated_at),
      captured = instant(order.financial_captured_at);
    if (
      order.financial_history_version !== 1 ||
      h.version !== 1 ||
      h.complete !== true ||
      h.order_id !== order.id ||
      parent === null ||
      captured === null ||
      instant(order.financial_order_updated_at) !== parent ||
      instant(h.order_updated_at) !== parent ||
      instant(h.captured_at) !== captured ||
      !Array.isArray(h.events) ||
      !Number.isSafeInteger(h.event_count) ||
      h.event_count !== h.events.length ||
      !Number.isSafeInteger(h.agreement_count) ||
      Number(h.agreement_count) < 0
    )
      return { complete: false, events: [] };
    const seen = new Set<string>(),
      agreements = new Map<string, string>();
    const events = h.events.map((value): Event => {
      const e = record(value),
        id = text(e.sale_id),
        agreementId = text(e.agreement_id);
      if (
        !/^gid:\/\/shopify\/[^/]+\/\d+$/.test(id) ||
        !/^gid:\/\/shopify\/[^/]+\/\d+$/.test(agreementId) ||
        seen.has(id)
      )
        throw new Error("Invalid or duplicate financial identity.");
      seen.add(id);
      const date = eventDate(e.happened_at),
        reason = text(e.agreement_reason);
      const metadata = `${text(e.happened_at)}:${reason}`;
      if (
        agreements.has(agreementId) &&
        agreements.get(agreementId) !== metadata
      )
        throw new Error("Inconsistent agreement.");
      agreements.set(agreementId, metadata);
      const action = text(e.action_type),
        lineType = text(e.line_type);
      if (
        !["ORDER", "RETURN", "UPDATE"].includes(action) ||
        ![
          "PRODUCT",
          "ADJUSTMENT",
          "SHIPPING",
          "DUTY",
          "FEE",
          "ADDITIONAL_FEE",
          "TIP",
          "GIFT_CARD",
        ].includes(lineType)
      )
        throw new Error("Unsupported financial event type.");
      const lineId = e.line_item_id === null ? null : text(e.line_item_id);
      if (lineId !== null && !/^\d+$/.test(lineId))
        throw new Error("Invalid financial item.");
      const quantity = e.quantity === null ? null : Number(e.quantity);
      if (
        e.quantity !== null &&
        (typeof e.quantity !== "number" || !Number.isSafeInteger(quantity))
      )
        throw new Error("Invalid signed quantity.");
      const currency = text(e.currency);
      if (currency !== order.currency)
        throw new Error("Financial currency mismatch.");
      amount(e.discount_after_tax); // Required source evidence, even though reports use before-tax discounts.
      return {
        id,
        agreementId,
        date,
        reason,
        action,
        lineType,
        lineId,
        quantity,
        currency,
        total: amount(e.total_amount),
        discount: amount(e.discount_before_tax),
        tax: amount(e.tax_amount),
      };
    });
    if (agreements.size > Number(h.agreement_count))
      return { complete: false, events: [] };
    return { complete: true, events };
  } catch {
    return { complete: false, events: [] };
  }
}
function within(date: string, period: Period): boolean {
  return date >= period.start && date <= period.end;
}
function signedQuantity(event: Event): number {
  if (event.lineType !== "PRODUCT" || event.quantity === null) return 0;
  return event.action === "RETURN" ? -Math.abs(event.quantity) : event.quantity;
}
function eligible(
  order: OrderRow,
  snapshot: Snapshot,
  filters: DbacFilters,
): boolean {
  return (
    salesOrderIncluded(
      order,
      snapshot.invoiceChannels?.get(order.id),
      filters,
    ) &&
    filters.payments.includes(payment(order)) &&
    (filters.source === "all" || source(order, snapshot) === filters.source)
  );
}
function historyExtent(order: OrderRow, period: Period): boolean {
  return (
    !!order.financial_first_event_date &&
    !!order.financial_last_event_date &&
    order.financial_first_event_date <= period.end &&
    order.financial_last_event_date >= period.start
  );
}
function couldAffect(order: OrderRow, period: Period): boolean {
  if (within(order.date, period) || historyExtent(order, period)) return true;
  // A stale old order may have new financial activity not present in its saved ledger.
  // Date extents alone cannot prove that the missing update has no contribution.
  return (
    order.date <= period.end &&
    (instant(order.updated_at) === null ||
      eventDate(order.updated_at) >= period.start)
  );
}
function buildContext(snapshot: Snapshot, filters: DbacFilters): Context {
  const orders = snapshot.orders.filter((order) =>
    eligible(order, snapshot, filters),
  );
  const shippingPolicies = new Map<
    string,
    ReturnType<typeof shippingOverride>
  >();
  const histories = new Map(
    orders.map((order) => {
      const history = financialHistory(order);
      const shipping = shippingOverride(order, history.events);
      shippingPolicies.set(
        order.id,
        filters.dateBasis === "invoice"
          ? { ...shipping, initialDate: reportingDate(order, "invoice") }
          : shipping,
      );
      // Project dates for reporting only. Never rewrite Shopify's saved ledger.
      // Subsequent edits and reversals retain the dates they actually occurred.
      if (filters.dateBasis === "invoice")
        return [
          order.id,
          {
            ...history,
            events: history.events.map((event) =>
              event.reason === "ORDER"
                ? { ...event, date: reportingDate(order, "invoice") }
                : event,
            ),
          },
        ] as const;
      return [order.id, history] as const;
    }),
  );
  const currencies = [
    ...new Set(
      orders
        .map((order) => order.currency)
        .filter((value): value is string => !!value),
    ),
  ];
  return {
    dateBasis: filters.dateBasis,
    snapshot,
    orders,
    histories,
    shippingPolicies,
    invoicePolicies: new Map(
      orders.map((order) => [
        order.id,
        invoicePolicy(
          order,
          histories.get(order.id)!.events,
          snapshot.invoiceReportingAvailable === true &&
            snapshot.invoiceChannels?.get(order.id)?.channel === "fh_roasted",
          !!shippingPolicies.get(order.id)?.decision,
        ),
      ]),
    ),
    lines: new Map(
      snapshot.items.map((item) => [`${item.order_id}:${item.line_id}`, item]),
    ),
    currency: currencies.length === 1 ? currencies[0] : null,
    moneyAvailable:
      currencies.length <= 1 && orders.every((order) => !!order.currency),
  };
}
function safe(value: number): number {
  if (!Number.isSafeInteger(value))
    throw new Error("Financial total exceeds safe integer cents.");
  return value;
}
/** Initial product value on the reporting basis; later activity is never AOV. */
function initialMerchandise(context: Context, order: OrderRow): number | null {
  const history = context.histories.get(order.id)!,
    policy = context.invoicePolicies.get(order.id)!;
  const initial = history.events.filter(
    (event) =>
      event.reason === "ORDER" &&
      event.action === "ORDER" &&
      event.lineType === "PRODUCT",
  );
  if (!history.complete || !initial.length || policy.missingMerchandise)
    return null;
  return safe(
    initial.reduce(
      (sum, event) =>
        sum +
        event.total -
        event.tax +
        merchandiseEventAdjustment(policy, event),
      0,
    ) +
      (policy.merchandiseResolution
        ? cents(policy.merchandiseResolution.amount)!
        : 0),
  );
}
function periodData(
  context: Context,
  period: Period | null,
  selected = context.orders,
): PeriodData {
  if (!period) return periodData(context, { start: "", end: "" }, []);
  const placed = selected.filter((order) =>
    within(reportingDate(order, context.dateBasis), period),
  );
  const activity: OrderRow[] = [],
    missing: OrderRow[] = [],
    events: Contribution[] = [];
  for (const order of selected) {
    const history = context.histories.get(order.id)!;
    if (!history.complete) {
      if (
        couldAffect(order, period) ||
        within(reportingDate(order, context.dateBasis), period)
      ) {
        missing.push(order);
        activity.push(order);
      }
      continue;
    }
    const entries = history.events.filter((event) =>
      within(event.date, period),
    );
    const invoiceDate = context.invoicePolicies.get(order.id)?.record
      ?.freightDate;
    const shippingDate = context.shippingPolicies.get(order.id)?.initialDate;
    if (
      entries.length ||
      within(reportingDate(order, context.dateBasis), period) ||
      (invoiceDate && within(invoiceDate, period)) ||
      (shippingDate &&
        context.shippingPolicies.get(order.id)?.decision &&
        within(shippingDate, period))
    )
      activity.push(order);
    for (const event of entries) events.push({ order, event });
  }
  let gross = 0,
    discounts = 0,
    reversals = 0,
    net = 0,
    shipping = 0,
    tax = 0,
    total = 0,
    quantity = 0,
    duties = 0,
    fees = 0,
    invoiceAdjustment = 0,
    invoiceAdjustmentAdded = 0,
    invoiceAdjustmentReversed = 0;
  // Retain both directions before signed events cancel in the net adjustment.
  // A zero-net Shopify return can still reverse restored invoice merchandise.
  const addInvoiceAdjustment = (amount: number) => {
    invoiceAdjustment += amount;
    if (amount >= 0) invoiceAdjustmentAdded += amount;
    else invoiceAdjustmentReversed -= amount;
  };
  for (const { order, event: e } of events) {
    if (e.lineType === "GIFT_CARD") continue; // Gift-card sales are liabilities, excluded by Shopify sales reports.
    const beforeTax = e.total - e.tax;
    total += e.total;
    tax += e.tax;
    if (e.lineType === "PRODUCT") {
      addInvoiceAdjustment(
        merchandiseEventAdjustment(context.invoicePolicies.get(order.id)!, e),
      );
      quantity += signedQuantity(e);
      net += beforeTax;
      // UPDATE reverses/replaces a prior price or discount contribution. Shopify
      // records those signed deltas in gross/discounts, not as a RETURN.
      if (e.action === "RETURN") reversals -= beforeTax;
      else {
        gross += beforeTax + e.discount;
        discounts += e.discount;
      }
    } else if (e.lineType === "ADJUSTMENT") {
      net += beforeTax;
      reversals -= beforeTax;
    } else if (e.lineType === "SHIPPING") shipping += beforeTax;
    else if (e.lineType === "DUTY") duties += beforeTax;
    else fees += beforeTax;
  }
  let invoiceFreight = 0,
    missingInvoiceOrders = 0,
    missingFreightOrders = 0;
  for (const order of activity) {
    const policy = context.invoicePolicies.get(order.id)!;
    const shippingPolicy = context.shippingPolicies.get(order.id)!;
    const shippingAdjustment =
      shippingPolicy.decision && within(shippingPolicy.initialDate, period)
        ? shippingPolicy.adjustment
        : 0;
    shipping += shippingAdjustment;
    total += shippingAdjustment;
    if (
      policy.merchandiseResolution &&
      policy.merchandiseDate &&
      within(policy.merchandiseDate, period)
    )
      addInvoiceAdjustment(cents(policy.merchandiseResolution.amount)!);
    if (policy.missingMerchandise) missingInvoiceOrders++;
    if (shippingPolicy.decision) {
      invoiceFreight +=
        context.histories
          .get(order.id)!
          .events.filter(
            (event) =>
              event.lineType === "SHIPPING" && within(event.date, period),
          )
          .reduce((sum, event) => sum + event.total - event.tax, 0) +
        shippingAdjustment;
    } else if (policy.record) {
      if (within(policy.record.freightDate, period))
        invoiceFreight += cents(policy.record.freight)!;
    } else if (policy.capturedFreight) {
      invoiceFreight += context.histories
        .get(order.id)!
        .events.filter(
          (e) => e.lineType === "SHIPPING" && within(e.date, period),
        )
        .reduce((sum, e) => sum + e.total - e.tax, 0);
    } else missingFreightOrders++;
  }
  const complete = missing.length === 0;
  const money = (value: number) =>
    complete && context.moneyAvailable ? safe(value) / 100 : null;
  // Use exactly the placed-order cohort, rather than the period's signed
  // adjustments (which can include returns or edits of much older orders).
  const initialValues = placed.map((order) =>
    initialMerchandise(context, order),
  );
  return {
    placed,
    activity,
    missing,
    events,
    totals: {
      orders: placed.length,
      activityOrders: activity.length,
      quantity:
        complete &&
        events.every(
          ({ event }) =>
            event.lineType !== "PRODUCT" || event.quantity !== null,
        )
          ? safe(quantity)
          : null,
      grossSales: money(gross),
      discounts: money(discounts),
      refunds: money(reversals),
      netSales: money(net),
      invoiceSales: missingInvoiceOrders
        ? null
        : money(net + invoiceAdjustment),
      invoiceAdjustment: money(invoiceAdjustment),
      invoiceAdjustmentAdded: money(invoiceAdjustmentAdded),
      invoiceAdjustmentReversed: money(invoiceAdjustmentReversed),
      invoiceFreight: missingFreightOrders ? null : money(invoiceFreight),
      missingInvoiceOrders,
      missingFreightOrders,
      shipping: money(shipping),
      tax: money(tax),
      totalSales: money(total),
      duties: money(duties),
      fees: money(fees),
      aov:
        context.moneyAvailable &&
        placed.length &&
        initialValues.every((value) => value !== null)
          ? safe(
              initialValues.reduce<number>((sum, value) => sum + value!, 0),
            ) /
            100 /
            placed.length
          : null,
    },
  };
}
function historyAvailable(snapshot: Snapshot, period: Period | null): boolean {
  return (
    !!period &&
    period.start >= REPORTING_HISTORY_START &&
    !!snapshot.firstOrderDate &&
    !!snapshot.lastOrderDate &&
    snapshot.firstOrderDate <= period.start &&
    snapshot.lastOrderDate >= period.end
  );
}
function bins(period: Period, comparisonDays: number) {
  const days = dates(period.start, period.end),
    size = days.length <= 60 ? 1 : days.length <= 366 ? 7 : 30;
  return Array.from({ length: Math.ceil(days.length / size) }, (_, i) => ({
    date: days[i * size],
    from: i * size,
    // A last-year range can contain an extra leap day. Fold its trailing
    // dates into the final bucket so charts retain the full comparison total.
    through:
      (i + 1) * size >= days.length
        ? Math.max(days.length, comparisonDays)
        : (i + 1) * size,
  }));
}
function subperiod(
  days: string[],
  bin: ReturnType<typeof bins>[number],
): Period | null {
  const list = days.slice(bin.from, bin.through);
  return list.length ? { start: list[0], end: list[list.length - 1] } : null;
}
type ItemDay = { net: number; quantity: number | null };
type ItemEntry = { item: ItemRow; days: Map<string, ItemDay> };
function itemIdentity(
  context: Context,
  contribution: Contribution,
): { key: string; item: ItemRow } {
  const { order, event } = contribution;
  const found = event.lineId
    ? context.lines.get(`${order.id}:${event.lineId}`)
    : undefined;
  if (found)
    return {
      key: found.variant_id
        ? `variant:${found.variant_id}`
        : `item:${JSON.stringify([found.product_id, found.sku, found.title, found.variant_title])}`,
      item: found,
    };
  const adjustment = event.lineType === "ADJUSTMENT";
  return {
    key: adjustment
      ? "financial:adjustments"
      : `financial:unidentified:${order.id}:${event.lineId ?? event.id}`,
    item: {
      order_id: order.id,
      line_id: event.lineId ?? event.id,
      product_id: null,
      variant_id: null,
      sku: null,
      title: adjustment ? "Order adjustments" : "Unidentified item",
      variant_title: null,
      quantity: null,
      current_quantity: null,
      unit_price: null,
      discounted_unit_price: null,
    },
  };
}
function itemDays(
  context: Context,
  period: PeriodData,
): Map<string, ItemEntry> {
  const result = new Map<string, ItemEntry>();
  for (const contribution of period.events) {
    if (!["PRODUCT", "ADJUSTMENT"].includes(contribution.event.lineType))
      continue;
    const { key, item } = itemIdentity(context, contribution),
      event = contribution.event;
    const entry = result.get(key) ?? { item, days: new Map<string, ItemDay>() };
    const day = entry.days.get(event.date) ?? { net: 0, quantity: 0 };
    day.net = safe(day.net + event.total - event.tax);
    day.quantity =
      day.quantity === null ||
      (event.lineType === "PRODUCT" && event.quantity === null)
        ? null
        : safe(day.quantity + signedQuantity(event));
    entry.days.set(event.date, day);
    result.set(key, entry);
  }
  return result;
}
function itemTotal(
  entry: ItemEntry | undefined,
  days: string[],
  complete: boolean,
  moneyAvailable: boolean,
) {
  const values = days.map(
    (date) => entry?.days.get(date) ?? { net: 0, quantity: 0 },
  );
  return {
    netSales:
      complete && moneyAvailable
        ? safe(values.reduce((sum, value) => sum + value.net, 0)) / 100
        : null,
    quantity:
      complete && values.every((value) => value.quantity !== null)
        ? safe(values.reduce((sum, value) => sum + (value.quantity ?? 0), 0))
        : null,
  };
}

export function summarizeFinancialHistory(
  snapshot: Snapshot,
  filters: DbacFilters,
): DbacSalesResponse {
  const context = buildContext(snapshot, filters),
    prior = comparisonPeriod(
      filters,
      filters.comparison,
      snapshot.fiscalPeriods,
    ),
    yoy = comparisonPeriod(filters, "yoy", snapshot.fiscalPeriods);
  const current = periodData(context, filters),
    before = periodData(context, prior),
    itemBefore = periodData(context, yoy);
  const allContext =
    filters.source === "all"
      ? context
      : buildContext(snapshot, { ...filters, source: "all" });
  const allCurrent = periodData(allContext, filters),
    allPrior = periodData(allContext, prior),
    allYoy = periodData(allContext, yoy);
  const unknown = (period: PeriodData) =>
    period.activity.filter((order) => source(order, snapshot) === "unavailable")
      .length;
  const comparisonHistory = historyAvailable(snapshot, prior),
    itemComparisonHistory = historyAvailable(snapshot, yoy);
  const comparisonAvailable =
    comparisonHistory &&
    before.missing.length === 0 &&
    (filters.source === "all" || unknown(allPrior) === 0);
  const itemComparisonAvailable =
    itemComparisonHistory &&
    itemBefore.missing.length === 0 &&
    (filters.source === "all" || unknown(allYoy) === 0);
  const currentDates = dates(filters.start, filters.end),
    previousDates = prior ? dates(prior.start, prior.end) : [],
    itemPreviousDates = yoy ? dates(yoy.start, yoy.end) : [];
  const binList = bins(
    filters,
    Math.max(previousDates.length, itemPreviousDates.length),
  );
  const aggregate = (period: Period | null, rows = context.orders) =>
    period ? periodData(context, period, rows).totals : null;
  const series = binList.map((bin) => {
    const now = aggregate(subperiod(currentDates, bin))!,
      earlier = comparisonAvailable
        ? aggregate(subperiod(previousDates, bin))
        : null;
    return {
      date: bin.date,
      comparisonDate: previousDates[bin.from] ?? null,
      netSales: current.missing.length ? null : now.netSales,
      shipping: current.missing.length ? null : now.shipping,
      invoiceAdjustment: current.missing.length ? null : now.invoiceAdjustment,
      missingInvoiceOrders: now.missingInvoiceOrders,
      invoiceSales:
        current.missing.length || current.totals.missingInvoiceOrders
          ? null
          : now.invoiceSales,
      invoiceFreight:
        current.missing.length || current.totals.missingFreightOrders
          ? null
          : now.invoiceFreight,
      quantity: current.missing.length ? null : now.quantity,
      orders: now.orders,
      comparisonNetSales: earlier?.netSales ?? null,
      comparisonShipping: earlier?.shipping ?? null,
      comparisonInvoiceAdjustment: earlier?.invoiceAdjustment ?? null,
      comparisonMissingInvoiceOrders: earlier?.missingInvoiceOrders,
      comparisonInvoiceSales: before.totals.missingInvoiceOrders
        ? null
        : (earlier?.invoiceSales ?? null),
      comparisonInvoiceFreight: before.totals.missingFreightOrders
        ? null
        : (earlier?.invoiceFreight ?? null),
      comparisonQuantity: earlier?.quantity ?? null,
      comparisonOrders: earlier?.orders ?? null,
    };
  });
  const nowItems = itemDays(context, current),
    beforeItems = itemDays(context, itemBefore);
  const items: DbacItem[] = [
    ...new Set([
      ...nowItems.keys(),
      ...(itemComparisonAvailable ? beforeItems.keys() : []),
    ]),
  ]
    .map((id) => {
      const now = nowItems.get(id),
        previous = beforeItems.get(id),
        definition = (now ?? previous)!.item;
      const currentValue = itemTotal(
        now,
        currentDates,
        current.missing.length === 0,
        context.moneyAvailable,
      );
      const previousValue = itemComparisonAvailable
        ? itemTotal(previous, itemPreviousDates, true, context.moneyAvailable)
        : null;
      return {
        id,
        productId: definition.product_id,
        variantId: definition.variant_id,
        sku: definition.sku,
        title: definition.title ?? "Untitled item",
        variantTitle: definition.variant_title,
        ...currentValue,
        comparisonQuantity: previousValue?.quantity ?? null,
        comparisonNetSales: previousValue?.netSales ?? null,
        series: binList.map((bin) => {
          const point = itemTotal(
            now,
            currentDates.slice(bin.from, bin.through),
            current.missing.length === 0,
            context.moneyAvailable,
          );
          const earlier =
            itemComparisonAvailable && itemPreviousDates[bin.from]
              ? itemTotal(
                  previous,
                  itemPreviousDates.slice(bin.from, bin.through),
                  true,
                  context.moneyAvailable,
                )
              : null;
          return {
            date: bin.date,
            comparisonDate: itemPreviousDates[bin.from] ?? null,
            ...point,
            comparisonNetSales: earlier?.netSales ?? null,
            comparisonQuantity: earlier?.quantity ?? null,
          };
        }),
      };
    })
    .sort(
      (a, b) =>
        (b.netSales ?? -Infinity) - (a.netSales ?? -Infinity) ||
        a.id.localeCompare(b.id),
    );
  const sourceComparison =
    comparisonAvailable && snapshot.sourceFiltering && unknown(allPrior) === 0;
  const sources: DbacSourceSummary[] = (
    ["shop", "subscriptions", "draft_orders", "other", "unavailable"] as const
  ).flatMap((key) => {
    const selected = context.orders.filter(
      (order) => source(order, snapshot) === key,
    );
    const now = periodData(context, filters, selected),
      earlier = periodData(context, prior, selected);
    if (
      !now.activity.length &&
      !earlier.activity.length &&
      !(snapshot.sourceFiltering && ["shop", "subscriptions"].includes(key))
    )
      return [];
    const comparable = sourceComparison && key !== "unavailable";
    return [
      {
        source: key,
        label: {
          shop: "Shop",
          subscriptions: "Subscriptions",
          draft_orders: "Draft-created orders",
          other: "Other",
          unavailable: "Source unavailable",
        }[key],
        orders: now.totals.orders,
        grossSales: current.missing.length ? null : now.totals.grossSales,
        discounts: current.missing.length ? null : now.totals.discounts,
        refunds: current.missing.length ? null : now.totals.refunds,
        netSales: current.missing.length ? null : now.totals.netSales,
        shipping: current.missing.length ? null : now.totals.shipping,
        invoiceSales: current.missing.length ? null : now.totals.invoiceSales,
        invoiceFreight: current.missing.length
          ? null
          : now.totals.invoiceFreight,
        invoiceAdjustment: current.missing.length
          ? null
          : now.totals.invoiceAdjustment,
        invoiceAdjustmentAdded: current.missing.length
          ? null
          : now.totals.invoiceAdjustmentAdded,
        invoiceAdjustmentReversed: current.missing.length
          ? null
          : now.totals.invoiceAdjustmentReversed,
        missingInvoiceOrders: now.totals.missingInvoiceOrders,
        missingFreightOrders: now.totals.missingFreightOrders,
        aov: now.totals.aov,
        share:
          current.totals.netSales && now.totals.netSales !== null
            ? now.totals.netSales / current.totals.netSales
            : null,
        comparisonNetSales: comparable ? earlier.totals.netSales : null,
        comparisonShipping: comparable ? earlier.totals.shipping : null,
        comparisonInvoiceSales: comparable ? earlier.totals.invoiceSales : null,
        comparisonInvoiceAdjustment: comparable
          ? earlier.totals.invoiceAdjustment
          : null,
        comparisonInvoiceAdjustmentAdded: comparable
          ? earlier.totals.invoiceAdjustmentAdded
          : null,
        comparisonInvoiceAdjustmentReversed: comparable
          ? earlier.totals.invoiceAdjustmentReversed
          : null,
        comparisonMissingInvoiceOrders: comparable
          ? earlier.totals.missingInvoiceOrders
          : undefined,
        comparisonInvoiceFreight: comparable
          ? earlier.totals.invoiceFreight
          : null,
        comparisonShare:
          comparable &&
          before.totals.netSales &&
          earlier.totals.netSales !== null
            ? earlier.totals.netSales / before.totals.netSales
            : null,
        series: binList.map((bin) => {
          const point = aggregate(subperiod(currentDates, bin), selected)!,
            previous = comparable
              ? aggregate(subperiod(previousDates, bin), selected)
              : null;
          return {
            date: bin.date,
            comparisonDate: previousDates[bin.from] ?? null,
            netSales: current.missing.length ? null : point.netSales,
            shipping: current.missing.length ? null : point.shipping,
            invoiceAdjustment: current.missing.length
              ? null
              : point.invoiceAdjustment,
            missingInvoiceOrders: point.missingInvoiceOrders,
            invoiceSales:
              current.missing.length || now.totals.missingInvoiceOrders
                ? null
                : point.invoiceSales,
            invoiceFreight:
              current.missing.length || now.totals.missingFreightOrders
                ? null
                : point.invoiceFreight,
            comparisonNetSales: previous?.netSales ?? null,
            comparisonShipping: previous?.shipping ?? null,
            comparisonInvoiceAdjustment: previous?.invoiceAdjustment ?? null,
            comparisonMissingInvoiceOrders: previous?.missingInvoiceOrders,
            comparisonInvoiceSales: earlier.totals.missingInvoiceOrders
              ? null
              : (previous?.invoiceSales ?? null),
            comparisonInvoiceFreight: earlier.totals.missingFreightOrders
              ? null
              : (previous?.invoiceFreight ?? null),
          };
        }),
      },
    ];
  });
  const warnings = [
    filters.dateBasis === "invoice"
      ? "Initial sales and order counts use recorded invoice dates, then planned invoice/ship dates, then entered/order dates. Later edits and reversals keep their activity dates. Test orders are excluded."
      : "Sales and reversals use each financial event's date in Central Time. Orders count real orders placed in the selected dates, including cancelled and unpaid orders; test orders are excluded.",
    "Average order value uses initial product sales after discounts and reporting pricing adjustments, divided by the same orders placed on the selected date basis. Shipping, tax, later edits and reversals are excluded. Missing initial prices remain unavailable. Item quantities are signed net quantities; order adjustments without an item remain a separate row.",
    "Payment filters use the order's current captured payment status, not its status at the time of each sale or reversal.",
    "Capture coverage indicates the saved date extent, not proof that every historical or deleted Shopify order is available. Longer charts group seven-day or thirty-day intervals.",
  ];
  if (
    current.missing.length ||
    before.missing.length ||
    itemBefore.missing.length
  )
    warnings.push(
      `${current.missing.length} selected-period, ${before.missing.length} comparison-period and ${itemBefore.missing.length} last-year orders have missing, stale or unsupported financial histories. Affected financial totals and quantities are unavailable until complete histories arrive.`,
    );
  if (!snapshot.sourceFiltering)
    warnings.push(
      "Order source metadata has not been captured; order source filters are unavailable.",
    );
  if (unknown(allCurrent) || unknown(allPrior) || unknown(allYoy))
    warnings.push(
      `${unknown(allCurrent)} selected-period orders and ${new Set([...allPrior.activity, ...allYoy.activity].filter((order) => source(order, snapshot) === "unavailable").map((order) => order.id)).size} comparison-period orders have unavailable or stale source metadata. Source-filtered results omit unclassified orders and are partial.`,
    );
  if (!comparisonHistory)
    warnings.push(
      prior
        ? "The comparison period extends beyond captured order history."
        : "The comparison fiscal period is missing from the brand calendar.",
    );
  if (!itemComparisonHistory)
    warnings.push(
      yoy
        ? "Last-year item comparisons extend beyond captured order history."
        : "The last-year fiscal period is missing from the brand calendar.",
    );
  if (filters.start < REPORTING_HISTORY_START)
    warnings.push(
      "Sales history before January 2024 contains selectively captured older orders and is incomplete.",
    );
  if (!context.moneyAvailable)
    warnings.push(
      "Financial totals are unavailable because currency evidence is missing or multiple currencies are present.",
    );
  return {
    financialBasis: "sales_events",
    brand: BRAND,
    shopDomain: SHOP_DOMAIN,
    timezone: TIMEZONE,
    currency: context.currency,
    filters,
    current: current.totals,
    comparison: comparisonAvailable ? before.totals : null,
    comparisonPeriod: prior,
    itemComparisonPeriod: yoy,
    series,
    sources,
    items,
    updatedAt: snapshot.updatedAt,
    coverage: {
      invoiceDateFallbackOrders:
        filters.dateBasis === "invoice"
          ? current.placed.filter(
              (order) => invoiceDateEvidence(order)?.basis !== "invoice",
            ).length
          : 0,
      firstOrderDate: snapshot.firstOrderDate,
      lastOrderDate: snapshot.lastOrderDate,
      comparisonAvailable,
      itemComparisonAvailable,
      financialComplete: current.missing.length === 0,
      comparisonFinancialComplete: before.missing.length === 0,
      itemComparisonFinancialComplete: itemBefore.missing.length === 0,
      missingFinancialOrders: current.missing.length,
      missingComparisonFinancialOrders: before.missing.length,
      missingItemComparisonFinancialOrders: itemBefore.missing.length,
    },
    capabilities: {
      invoiceValues: snapshot.invoiceReportingAvailable === true,
      sourceFiltering: snapshot.sourceFiltering,
      paymentFiltering: true,
      refunds: current.missing.length === 0,
      itemNetSales: current.missing.length === 0 && context.moneyAvailable,
    },
    warnings,
  };
}

export function summarizeFinancialOrders(
  snapshot: Snapshot,
  filters: DbacFilters,
  page: number,
  pageSize: number,
  query = "",
): DbacOrdersResponse {
  const context = buildContext(snapshot, filters),
    period = periodData(context, filters),
    q = query.toLowerCase();
  const rows = period.activity
    .filter(
      (order) =>
        !q ||
        order.id.toLowerCase().includes(q) ||
        order.name?.toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        reportingDate(b, filters.dateBasis).localeCompare(
          reportingDate(a, filters.dateBasis),
        ) || b.id.localeCompare(a.id),
    );
  const orders: DbacOrder[] = rows
    .slice((page - 1) * pageSize, page * pageSize)
    .map((order) => {
      const contribution = periodData(context, filters, [order]).totals;
      return {
        id: order.id,
        name: order.name ?? order.id,
        date: order.date,
        reportingDate: reportingDate(order, filters.dateBasis),
        dateBasis:
          filters.dateBasis === "invoice"
            ? (invoiceDateEvidence(order)?.basis ?? "order")
            : "order",
        source: source(order, snapshot),
        sourceName:
          source(order, snapshot) === "unavailable" ? null : order.source_name,
        paymentStatus: payment(order),
        fulfillmentStatus: order.fulfillment_status,
        currency: order.currency,
        subtotal: contribution.netSales,
        netSales: contribution.netSales,
        invoiceSales: contribution.invoiceSales,
        invoiceFreight: contribution.invoiceFreight,
        invoiceAdjustment: contribution.invoiceAdjustment,
        invoiceAdjustmentAdded: contribution.invoiceAdjustmentAdded,
        invoiceAdjustmentReversed: contribution.invoiceAdjustmentReversed,
        missingInvoiceOrders: contribution.missingInvoiceOrders,
        missingFreightOrders: contribution.missingFreightOrders,
        grossSales: contribution.grossSales,
        discounts: contribution.discounts,
        refunds: contribution.refunds,
        shipping: contribution.shipping,
        tax: contribution.tax,
        totalSales: contribution.totalSales,
        quantity: contribution.quantity,
        financialComplete: context.histories.get(order.id)!.complete,
        placedInPeriod: within(
          reportingDate(order, filters.dateBasis),
          filters,
        ),
      };
    });
  return {
    financialBasis: "sales_events",
    placedOrders: period.placed.length,
    orders,
    page,
    pageSize,
    total: rows.length,
    hasMore: page * pageSize < rows.length,
    filters,
  };
}
