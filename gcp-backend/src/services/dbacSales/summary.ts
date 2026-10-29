import {
  BRAND,
  SHOP_DOMAIN,
  TIMEZONE,
  REPORTING_HISTORY_START,
  comparisonPeriod,
  dates,
} from "./filters";
import type {
  DbacFilters,
  DbacItem,
  DbacOrder,
  DbacPayment,
  DbacSalesResponse,
  DbacSourceSummary,
  DbacTotals,
} from "./types";
import {
  summarizeFinancialHistory,
  summarizeFinancialOrders,
} from "./financialHistory";
import type { FiscalPeriod, PeriodRange } from "./fiscalPeriods";
import { salesOrderIncluded } from "./salesInclusion";
import { salesInclusionDecision } from "./salesInclusionDecision";

export type OrderRow = {
  id: string;
  name: string | null;
  date: string;
  currency: string | null;
  payment_status: string | null;
  fulfillment_status: string | null;
  is_test: boolean | null;
  cancelled_at: string | null;
  taxes_included: boolean | null;
  subtotal: string | null;
  total: string | null;
  discounts: string | null;
  original_subtotal: string | null;
  original_discounts: string | null;
  refunds: string | null;
  shipping: string | null;
  tax: string | null;
  source_name: string | null;
  sales_channel: string | null;
  tags: string[] | string | null;
  snapshot_id: string | null;
  source_snapshot_id: string | null;
  updated_at?: string | null;
  financial_history_version?: number | null;
  financial_order_updated_at?: string | null;
  financial_captured_at?: string | null;
  financial_history?: unknown;
  invoice_reporting?: unknown;
  financial_first_event_date?: string | null;
  financial_last_event_date?: string | null;
};
export type ItemRow = {
  order_id: string;
  line_id: string;
  product_id: string | null;
  variant_id: string | null;
  sku: string | null;
  title: string | null;
  variant_title: string | null;
  quantity: string | number | null;
  current_quantity: string | number | null;
  unit_price: string | null;
  discounted_unit_price: string | null;
};
export type Snapshot = {
  fiscalPeriods?: FiscalPeriod[];
  orders: OrderRow[];
  items: ItemRow[];
  firstOrderDate: string | null;
  lastOrderDate: string | null;
  updatedAt: string | null;
  sourceFiltering: boolean;
  metadataVersioned: boolean;
  financialAccounting?: boolean;
  invoiceReportingAvailable?: boolean;
  invoiceChannels?: ReadonlyMap<
    string,
    { channel: string; customerId?: string | null; requireReview?: boolean }
  >;
};

export function cents(value: string | number | null): number | null {
  if (value === null) return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(String(value));
  if (!match) throw new Error("Captured financial value is invalid.");
  const fractional = (match[3] ?? "").padEnd(4, "0");
  const rounded =
    BigInt(match[2]) * 100n +
    BigInt(fractional.slice(0, 2)) +
    (Number(fractional.slice(2)) >= 50 ? 1n : 0n);
  const result = Number(match[1] ? -rounded : rounded);
  if (!Number.isSafeInteger(result))
    throw new Error("Captured financial value is out of range.");
  return result;
}
function units(value: string | number | null): number {
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error("Captured item quantity is invalid.");
  return number;
}
export function currentUnits(item: ItemRow): number {
  return units(item.current_quantity ?? item.quantity);
}
export function payment(order: OrderRow): DbacPayment {
  const status = order.payment_status?.toLowerCase();
  return [
    "paid",
    "pending",
    "authorized",
    "partially_paid",
    "partially_refunded",
    "refunded",
    "voided",
  ].includes(status ?? "")
    ? (status as DbacPayment)
    : "unknown";
}
export function source(
  order: OrderRow,
  snapshot: Pick<Snapshot, "sourceFiltering" | "metadataVersioned">,
): DbacOrder["source"] {
  if (
    !snapshot.sourceFiltering ||
    (snapshot.metadataVersioned &&
      (!order.snapshot_id || order.source_snapshot_id !== order.snapshot_id))
  )
    return "unavailable";
  const name = order.source_name?.toLowerCase().trim() ?? "";
  const tags = Array.isArray(order.tags)
    ? order.tags
    : String(order.tags ?? "").split(",");
  if (
    [
      "294517",
      "recharge",
      "subscription_checkout",
      "subscription_contract",
      "subscription_contract_checkout_one",
    ].includes(name) ||
    tags.some((tag) => /^subscription$/i.test(tag.trim()))
  )
    return "subscriptions";
  if (
    ["web", "shop"].includes(name) ||
    ["shop", "online store"].includes(
      order.sales_channel?.toLowerCase().trim() ?? "",
    )
  )
    return "shop";
  if (["shopify_draft_order", "draft_order"].includes(name))
    return "draft_orders";
  return name || order.sales_channel ? "other" : "unavailable";
}
export function eligible(
  order: OrderRow,
  filters: DbacFilters,
  snapshot: Snapshot,
): boolean {
  if (
    !salesOrderIncluded(
      order,
      snapshot.invoiceChannels?.get(order.id),
      filters,
    ) ||
    (order.cancelled_at && salesInclusionDecision(order)?.mode !== "include")
  )
    return false;
  // Draft-origin orders are completed Shopify Order records; filter by payment status.
  return (
    filters.payments.includes(payment(order)) &&
    (filters.source === "all" || source(order, snapshot) === filters.source)
  );
}
function net(order: OrderRow): number | null {
  // currentSubtotal already accounts for discounts and returned / removed quantities.
  // Tax-inclusive orders need item tax evidence that the serving table does not provide.
  return order.taxes_included === false ? cents(order.subtotal) : null;
}
function sum(values: (number | null)[]): number | null {
  if (values.some((value) => value === null)) return null;
  const result = values.reduce<number>(
    (total, value) => total + (value ?? 0),
    0,
  );
  if (!Number.isSafeInteger(result))
    throw new Error("Captured financial total is out of range.");
  return result;
}
function dollars(value: number | null): number | null {
  return value === null ? null : value / 100;
}
function totals(
  orders: OrderRow[],
  itemMap: Map<string, ItemRow[]>,
  moneyAvailable: boolean,
): DbacTotals {
  const totalNet = sum(orders.map(net));
  const gross = sum(
    orders.map((order) => {
      const subtotal = cents(order.original_subtotal),
        discount = cents(order.original_discounts);
      return subtotal === null ||
        discount === null ||
        order.taxes_included !== false
        ? null
        : subtotal + discount;
    }),
  );
  const amount = (
    key: "discounts" | "refunds" | "shipping" | "tax" | "total",
  ) =>
    moneyAvailable
      ? dollars(sum(orders.map((order) => cents(order[key]))))
      : null;
  return {
    orders: orders.length,
    quantity: orders.reduce(
      (total, order) =>
        total +
        (itemMap.get(order.id) ?? []).reduce(
          (q, item) => q + currentUnits(item),
          0,
        ),
      0,
    ),
    netSales: moneyAvailable ? dollars(totalNet) : null,
    grossSales: moneyAvailable ? dollars(gross) : null,
    discounts: amount("discounts"),
    refunds: amount("refunds"),
    shipping: amount("shipping"),
    tax: amount("tax"),
    totalSales: amount("total"),
    // Snapshots cannot establish initial agreements or reporting adjustments.
    aov: null,
  };
}

export function allocateCents(
  amount: number,
  weights: (number | bigint)[],
): number[] {
  if (!Number.isSafeInteger(amount))
    throw new Error("Invalid allocation amount.");
  const integerWeights = weights.map((weight) => {
    if (
      typeof weight === "number" &&
      (!Number.isSafeInteger(weight) || weight < 0)
    )
      throw new Error("Invalid allocation weight.");
    if (weight < 0) throw new Error("Invalid allocation weight.");
    return BigInt(weight);
  });
  const sumWeights = integerWeights.reduce((total, value) => total + value, 0n);
  if (!sumWeights) return weights.map(() => 0);
  const positive = BigInt(Math.abs(amount)),
    sign = amount < 0 ? -1 : 1;
  const numerators = integerWeights.map((weight) => positive * weight);
  const result = numerators.map((value) => Number(value / sumWeights));
  const remaining =
    Number(positive) - result.reduce((total, value) => total + value, 0);
  const ranking = numerators
    .map((value, index) => ({ index, remainder: value % sumWeights }))
    .sort((a, b) =>
      a.remainder > b.remainder
        ? -1
        : a.remainder < b.remainder
          ? 1
          : a.index - b.index,
    );
  for (let i = 0; i < remaining; i++) result[ranking[i].index]++;
  return result.map((value) => value * sign);
}
function priceWeight(item: ItemRow): bigint {
  const quantity = currentUnits(item);
  if (!quantity) return 0n;
  const value = item.discounted_unit_price ?? item.unit_price;
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(value ?? ""));
  if (!match) throw new Error("Captured item price is invalid.");
  return (
    (BigInt(match[1]) * 10_000n + BigInt((match[2] ?? "").padEnd(4, "0"))) *
    BigInt(quantity)
  );
}
function itemKey(item: ItemRow): string {
  if (item.variant_id) return `variant:${item.variant_id}`;
  return `item:${JSON.stringify([item.product_id, item.sku, item.title, item.variant_title])}`;
}
type ItemDay = { net: number | null; quantity: number };
function itemDaily(
  orders: OrderRow[],
  itemMap: Map<string, ItemRow[]>,
  moneyAvailable: boolean,
) {
  const result = new Map<
    string,
    { item: ItemRow; days: Map<string, ItemDay> }
  >();
  for (const order of orders) {
    const items = itemMap.get(order.id) ?? [];
    const pricesAvailable = items.every(
      (item) =>
        currentUnits(item) === 0 ||
        (item.discounted_unit_price ?? item.unit_price) !== null,
    );
    const weights = items.map((item) =>
      pricesAvailable ? priceWeight(item) : 0n,
    );
    const subtotal = moneyAvailable ? net(order) : null;
    // Missing prices make allocation unknowable; never move unexplained order dollars to a random item.
    const allocation =
      pricesAvailable &&
      subtotal !== null &&
      (subtotal === 0 || weights.some((weight) => weight > 0n))
        ? allocateCents(subtotal, weights)
        : null;
    items.forEach((item, i) => {
      const key = itemKey(item);
      const entry = result.get(key) ?? {
        item,
        days: new Map<string, ItemDay>(),
      };
      const day = entry.days.get(order.date) ?? { net: 0, quantity: 0 };
      day.quantity += currentUnits(item);
      day.net =
        day.net === null || allocation === null
          ? null
          : day.net + allocation[i];
      entry.days.set(order.date, day);
      result.set(key, entry);
    });
  }
  return result;
}
function buckets(start: string, end: string, comparisonDays: number) {
  const days = dates(start, end);
  const size = days.length <= 60 ? 1 : days.length <= 366 ? 7 : 30;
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
function between(orders: OrderRow[], period: PeriodRange | null) {
  if (!period) return [];
  return orders.filter(
    (order) => order.date >= period.start && order.date <= period.end,
  );
}
function available(snapshot: Snapshot, period: PeriodRange | null) {
  // Capture coverage establishes an available date extent, not a guarantee of every historical order.
  return (
    !!period &&
    period.start >= REPORTING_HISTORY_START &&
    !!snapshot.firstOrderDate &&
    !!snapshot.lastOrderDate &&
    snapshot.firstOrderDate <= period.start &&
    snapshot.lastOrderDate >= period.end
  );
}
export function summarize(
  snapshot: Snapshot,
  filters: DbacFilters,
): DbacSalesResponse {
  if (snapshot.financialAccounting)
    return summarizeFinancialHistory(snapshot, filters);
  const eligibleOrders = snapshot.orders.filter((order) =>
    eligible(order, filters, snapshot),
  );
  const prior = comparisonPeriod(
      filters,
      filters.comparison,
      snapshot.fiscalPeriods,
    ),
    yoy = comparisonPeriod(filters, "yoy", snapshot.fiscalPeriods);
  const currentOrders = between(eligibleOrders, filters),
    previousOrders = between(eligibleOrders, prior),
    itemPreviousOrders = between(eligibleOrders, yoy);
  const relevant = [...currentOrders, ...previousOrders, ...itemPreviousOrders];
  const currencies = [
    ...new Set(
      relevant
        .map((order) => order.currency)
        .filter((value): value is string => !!value),
    ),
  ];
  const currency = currencies.length === 1 ? currencies[0] : null;
  const moneyAvailable =
    currencies.length <= 1 && !relevant.some((order) => !order.currency);
  const itemMap = new Map<string, ItemRow[]>();
  for (const item of snapshot.items) {
    const list = itemMap.get(item.order_id) ?? [];
    list.push(item);
    itemMap.set(item.order_id, list);
  }
  const unclassifiedOrders = snapshot.orders.filter(
    (order) =>
      eligible(order, { ...filters, source: "all" }, snapshot) &&
      source(order, snapshot) === "unavailable",
  );
  const unknownPrior = between(unclassifiedOrders, prior).length,
    unknownYoy = between(unclassifiedOrders, yoy).length;
  const comparisonHistoryAvailable = available(snapshot, prior),
    itemComparisonHistoryAvailable = available(snapshot, yoy);
  const comparisonAvailable =
      comparisonHistoryAvailable &&
      (filters.source === "all" || unknownPrior === 0),
    itemComparisonAvailable =
      itemComparisonHistoryAvailable &&
      (filters.source === "all" || unknownYoy === 0);
  const current = totals(currentOrders, itemMap, moneyAvailable);
  const comparison = comparisonAvailable
    ? totals(previousOrders, itemMap, moneyAvailable)
    : null;
  const currentDates = dates(filters.start, filters.end),
    previousDates = prior ? dates(prior.start, prior.end) : [],
    itemPreviousDates = yoy ? dates(yoy.start, yoy.end) : [];
  const binList = buckets(
    filters.start,
    filters.end,
    Math.max(previousDates.length, itemPreviousDates.length),
  );
  const aggregateBin = (
    orders: OrderRow[],
    dayList: string[],
    bin: (typeof binList)[number],
  ) =>
    totals(
      orders.filter((order) =>
        dayList.slice(bin.from, bin.through).includes(order.date),
      ),
      itemMap,
      moneyAvailable,
    );
  const series = binList.map((bin) => {
    const now = aggregateBin(currentOrders, currentDates, bin),
      before =
        comparisonAvailable && previousDates[bin.from]
          ? aggregateBin(previousOrders, previousDates, bin)
          : null;
    return {
      date: bin.date,
      comparisonDate: previousDates[bin.from] ?? null,
      netSales: now.netSales,
      shipping: now.shipping,
      quantity: now.quantity,
      orders: now.orders,
      comparisonNetSales: before?.netSales ?? null,
      comparisonShipping: before?.shipping ?? null,
      comparisonQuantity: before?.quantity ?? null,
      comparisonOrders: before?.orders ?? null,
    };
  });
  const nowItems = itemDaily(currentOrders, itemMap, moneyAvailable),
    beforeItems = itemDaily(itemPreviousOrders, itemMap, moneyAvailable);
  const itemDayTotals = (
    entry: ReturnType<typeof itemDaily> extends Map<string, infer E>
      ? E | undefined
      : never,
    days: string[],
  ) => {
    const rows = days.map(
      (date) => entry?.days.get(date) ?? { net: 0, quantity: 0 },
    );
    return {
      netSales: moneyAvailable
        ? dollars(sum(rows.map((row) => row.net)))
        : null,
      quantity: rows.reduce((sum, row) => sum + row.quantity, 0),
    };
  };
  const items: DbacItem[] = [
    ...new Set([
      ...nowItems.keys(),
      ...(itemComparisonAvailable ? beforeItems.keys() : []),
    ]),
  ]
    .map((id) => {
      const now = nowItems.get(id),
        before = beforeItems.get(id),
        definition = (now ?? before)!.item;
      const total = itemDayTotals(now, currentDates),
        earlier = itemComparisonAvailable
          ? itemDayTotals(before, itemPreviousDates)
          : null;
      return {
        id,
        productId: definition.product_id,
        variantId: definition.variant_id,
        sku: definition.sku,
        title: definition.title ?? "Untitled item",
        variantTitle: definition.variant_title,
        quantity: total.quantity,
        netSales: total.netSales,
        comparisonQuantity: earlier?.quantity ?? null,
        comparisonNetSales: earlier?.netSales ?? null,
        series: binList.map((bin) => {
          const nowPoint = itemDayTotals(
              now,
              currentDates.slice(bin.from, bin.through),
            ),
            beforePoint =
              itemComparisonAvailable && itemPreviousDates[bin.from]
                ? itemDayTotals(
                    before,
                    itemPreviousDates.slice(bin.from, bin.through),
                  )
                : null;
          return {
            date: bin.date,
            comparisonDate: itemPreviousDates[bin.from] ?? null,
            netSales: nowPoint.netSales,
            quantity: nowPoint.quantity,
            comparisonNetSales: beforePoint?.netSales ?? null,
            comparisonQuantity: beforePoint?.quantity ?? null,
          };
        }),
      };
    })
    .sort(
      (a, b) =>
        (b.netSales ?? -Infinity) - (a.netSales ?? -Infinity) ||
        a.id.localeCompare(b.id),
    );
  const warnings = [
    "Financials are the latest captured state of orders placed in this period, not transactions or refunds issued during the period.",
    "Average order value is unavailable without initial financial agreements and reporting pricing adjustments; current order subtotals are not substituted.",
    "Item net sales allocate each order's captured net subtotal across surviving quantities and discounted unit prices; they are an estimate of item revenue.",
    "Gross sales reconstruct the original subtotal before original discounts; discounts and refunds describe the captured order state.",
    "Capture coverage is the available date extent and does not establish complete historical order coverage. Longer charts group dates into seven-day or thirty-day intervals.",
  ];
  if (!snapshot.sourceFiltering)
    warnings.push(
      "Order source metadata has not been captured; order source filters are unavailable.",
    );
  const unknownSources = between(unclassifiedOrders, filters).length;
  const unknownComparisons = new Set(
    [
      ...between(unclassifiedOrders, prior),
      ...between(unclassifiedOrders, yoy),
    ].map((order) => order.id),
  ).size;
  if (snapshot.sourceFiltering && (unknownSources || unknownComparisons))
    warnings.push(
      `${unknownSources} selected-period orders and ${unknownComparisons} comparison-period orders have unavailable or stale source metadata. Source-filtered results omit unclassified orders and are partial.`,
    );
  if (!comparisonHistoryAvailable)
    warnings.push(
      prior
        ? "The comparison period extends beyond captured order history."
        : "The comparison fiscal period is missing from the brand calendar.",
    );
  if (!itemComparisonHistoryAvailable)
    warnings.push(
      yoy
        ? "Last-year item comparisons extend beyond captured order history."
        : "The last-year fiscal period is missing from the brand calendar.",
    );
  if (filters.source !== "all" && (unknownPrior || unknownYoy))
    warnings.push(
      "Source comparisons are unavailable where comparison-period orders have unclassified source metadata.",
    );
  if (filters.start < REPORTING_HISTORY_START)
    warnings.push(
      "Sales history before January 2024 contains selectively captured older orders and is incomplete.",
    );
  if (!moneyAvailable)
    warnings.push(
      "Financial totals are unavailable because currency evidence is missing or multiple currencies are present.",
    );
  if (relevant.some((order) => order.taxes_included !== false))
    warnings.push(
      "Net sales are unavailable for orders without confirmed tax-exclusive subtotals.",
    );
  // A valid all-orders comparison does not establish valid source groups: any
  // unclassified previous order could belong to a classified source.
  const sourceComparisonAvailable =
    comparisonAvailable && snapshot.sourceFiltering && unknownPrior === 0;
  const sources: DbacSourceSummary[] = (
    ["shop", "subscriptions", "draft_orders", "other", "unavailable"] as const
  ).flatMap((key): DbacSourceSummary[] => {
    const rows = currentOrders.filter(
        (order) => source(order, snapshot) === key,
      ),
      earlierRows = previousOrders.filter(
        (order) => source(order, snapshot) === key,
      ),
      summary = totals(rows, itemMap, moneyAvailable),
      earlier =
        sourceComparisonAvailable && key !== "unavailable"
          ? totals(earlierRows, itemMap, moneyAvailable)
          : null;
    if (
      rows.length === 0 &&
      earlierRows.length === 0 &&
      !(snapshot.sourceFiltering && ["shop", "subscriptions"].includes(key))
    )
      return [];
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
        orders: rows.length,
        grossSales: summary.grossSales,
        discounts: summary.discounts,
        refunds: summary.refunds,
        netSales: summary.netSales,
        shipping: summary.shipping,
        aov: summary.aov,
        share:
          current.netSales && summary.netSales !== null
            ? summary.netSales / current.netSales
            : null,
        comparisonNetSales: earlier?.netSales ?? null,
        comparisonShipping: earlier?.shipping ?? null,
        comparisonShare:
          comparison?.netSales && earlier && earlier.netSales !== null
            ? earlier.netSales / comparison.netSales
            : null,
        series: binList.map((bin) => {
          const point = aggregateBin(rows, currentDates, bin),
            beforePoint =
              earlier && previousDates[bin.from]
                ? aggregateBin(earlierRows, previousDates, bin)
                : null;
          return {
            date: bin.date,
            comparisonDate: previousDates[bin.from] ?? null,
            netSales: point.netSales,
            shipping: point.shipping,
            comparisonNetSales: beforePoint?.netSales ?? null,
            comparisonShipping: beforePoint?.shipping ?? null,
          };
        }),
      },
    ];
  });
  return {
    financialBasis: "order_snapshots",
    brand: BRAND,
    shopDomain: SHOP_DOMAIN,
    timezone: TIMEZONE,
    currency,
    filters,
    current,
    comparison,
    comparisonPeriod: prior,
    itemComparisonPeriod: yoy,
    series,
    sources,
    items,
    updatedAt: snapshot.updatedAt,
    coverage: {
      firstOrderDate: snapshot.firstOrderDate,
      lastOrderDate: snapshot.lastOrderDate,
      comparisonAvailable,
      itemComparisonAvailable,
    },
    capabilities: {
      sourceFiltering: snapshot.sourceFiltering,
      paymentFiltering: true,
      refunds: relevant.every((order) => order.refunds !== null),
      itemNetSales: items.every((item) => item.netSales !== null),
    },
    warnings,
  };
}
export function summarizeOrders(
  snapshot: Snapshot,
  filters: DbacFilters,
  page: number,
  pageSize: number,
  query = "",
) {
  if (snapshot.financialAccounting)
    return summarizeFinancialOrders(snapshot, filters, page, pageSize, query);
  const itemMap = new Map<string, ItemRow[]>();
  for (const item of snapshot.items) {
    const list = itemMap.get(item.order_id) ?? [];
    list.push(item);
    itemMap.set(item.order_id, list);
  }
  const q = query.toLowerCase();
  const rows = snapshot.orders
    .filter(
      (order) =>
        order.date >= filters.start &&
        order.date <= filters.end &&
        eligible(order, filters, snapshot) &&
        (!q ||
          order.id.toLowerCase().includes(q) ||
          order.name?.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const orders: DbacOrder[] = rows
    .slice((page - 1) * pageSize, page * pageSize)
    .map((order) => ({
      id: order.id,
      name: order.name ?? order.id,
      date: order.date,
      source: source(order, snapshot),
      sourceName:
        source(order, snapshot) === "unavailable" ? null : order.source_name,
      paymentStatus: payment(order),
      fulfillmentStatus: order.fulfillment_status,
      subtotal: dollars(cents(order.subtotal)),
      discounts: dollars(cents(order.discounts)),
      shipping: dollars(cents(order.shipping)),
      tax: dollars(cents(order.tax)),
      refunds: dollars(cents(order.refunds)),
      netSales: dollars(net(order)),
      totalSales: dollars(cents(order.total)),
      currency: order.currency,
      quantity: (itemMap.get(order.id) ?? []).reduce(
        (sum, item) => sum + currentUnits(item),
        0,
      ),
    }));
  return {
    orders,
    page,
    pageSize,
    total: rows.length,
    hasMore: page * pageSize < rows.length,
    filters,
  };
}
