import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import {
  buildOrderPricingList,
  buildOrderPricingReview,
  orderPricingToken,
} from "./orderPricing";
import { invoiceFinancialHash } from "./invoiceValues";
import { BRAND, SHOP_DOMAIN, parseFilters } from "./filters";
import type { OrderRow, Snapshot } from "./summary";
import type { ReportClassification } from "./channelReporting";
import type { DbacFilters } from "./types";

test("pricing decisions validate amounts, scope writes, lock revisions, audit atomically, reject stale/excluded orders and reset cleanly", async (t) => {
  const req = createRequire(__filename),
    stamp = "2026-10-02T00:00:00Z";
  let order = {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    updated_at: stamp,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_history_version: 1,
    invoice_reporting: { dateEvidence: { preserve: true } },
    financial_history: {
      version: 1,
      order_id: "123",
      order_updated_at: stamp,
      captured_at: stamp,
      complete: true,
      event_count: 1,
      agreement_count: 1,
      events: [
        {
          sale_id: "gid://shopify/ProductSale/1",
          agreement_id: "gid://shopify/OrderAgreement/1",
          happened_at: "2026-09-10T12:00:00Z",
          agreement_reason: "ORDER",
          action_type: "ORDER",
          line_type: "PRODUCT",
          line_item_id: "10",
          quantity: 1,
          currency: "USD",
          total_amount: "80.00",
          tax_amount: "0.00",
          discount_before_tax: "20.00",
          discount_after_tax: "0.00",
        },
      ],
    },
  } as unknown as OrderRow;
  let classification = {
    channel: "fh_roasted" as const,
    customerId: "gid://shopify/Customer/1",
  };
  const calls: { sql: string; values?: unknown[] }[] = [];
  let failAudit = false;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: [order] };
      if (sql.includes("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("audit unavailable");
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  };
  class ChannelError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  }
  for (const [name, value] of [
    ["../../config/db", { pool: { connect: async () => client } }],
    [
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        classifyOrders: async () => new Map([[order.id, classification]]),
      },
    ],
  ] as [string, unknown][]) {
    const id = req.resolve(name),
      previous = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (previous) req.cache[id] = previous;
      else delete req.cache[id];
    });
  }
  const repo = req(
    "../../repositories/dbacOrderPricing.repo",
  ) as typeof import("../../repositories/dbacOrderPricing.repo");
  const input = (
    mode = "restore_discount",
    extra: Record<string, unknown> = {},
  ) =>
    repo.validateOrderPricing({
      orderId: order.id,
      expectedToken: orderPricingToken(order, classification),
      mode,
      source: "Confirmed note",
      ...extra,
    });
  for (const amount of ["", "-1", "0.001", "1e2", "NaN", "999999999", 5])
    assert.throws(() => input("manual_amount", { amount }));
  assert.equal(input("manual_amount", { amount: "0" }).amount, "0.00");
  assert.throws(() => input("restore_discount", { source: " " }));
  await repo.saveOrderPricing(input(), "72");
  const update = calls.find((c) =>
    c.sql.startsWith("UPDATE serving.shopify_orders"),
  )!;
  assert.deepEqual(update.values!.slice(1), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  const saved = JSON.parse(update.values![0] as string);
  assert.deepEqual(saved.dateEvidence, { preserve: true });
  assert.equal(saved.pricingDecision.actor, "72");
  assert.equal(
    saved.pricingDecision.financialHash,
    invoiceFinancialHash(order),
  );
  assert(
    calls.some(
      (c) => c.sql.includes("FOR UPDATE") && c.sql.includes("revisions"),
    ),
  );
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing({ ...input(), expectedToken: "0".repeat(64) }, "72"),
    /changed/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  await assert.rejects(
    repo.saveOrderPricing(input("manual_amount", { amount: "100.00" }), "72"),
    /only available/,
  );
  calls.length = 0;
  failAudit = true;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /audit unavailable/,
  );
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  order = {
    ...order,
    invoice_reporting: { ...saved, merchandiseResolution: { old: true } },
  };
  calls.length = 0;
  await repo.saveOrderPricing(input("default", { source: undefined }), "72");
  const reset = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.deepEqual(reset, { dateEvidence: { preserve: true } });
  order = {
    ...order,
    invoice_reporting: {
      workbookExclusion: {
        version: 1,
        orderId: order.id,
        customerId: classification.customerId,
        channel: classification.channel,
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2024-12-29",
        cutoff: "2026-10-02",
        reportingDate: order.date,
        source: `workbook:${"a".repeat(64)}`,
      },
    },
  };
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /excluded from sales/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  const savedFlag = order.invoice_reporting as Record<string, unknown>;
  const inclusion = {
    version: 1,
    brand: "dunn_brothers",
    shopDomain: "dunn-brothers-coffee.myshopify.com",
    orderId: order.id,
    mode: "include",
    reason: "Approved customer order",
    actor: { id: "72", name: "Admin", email: "admin@example.com" },
    savedAt: stamp,
  };
  order = {
    ...order,
    invoice_reporting: { ...savedFlag, salesInclusion: inclusion },
  };
  calls.length = 0;
  await repo.saveOrderPricing(input(), "72");
  const pricingAfterInclude = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.deepEqual(pricingAfterInclude.salesInclusion, inclusion);
  assert.deepEqual(
    pricingAfterInclude.workbookExclusion,
    savedFlag.workbookExclusion,
  );
  order = {
    ...order,
    invoice_reporting: {
      ...savedFlag,
      salesInclusion: { ...inclusion, mode: "exclude" },
    },
  };
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /excluded from sales/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  const staleMapping = input();
  classification = {
    ...classification,
    customerId: "gid://shopify/Customer/2",
  };
  await assert.rejects(repo.saveOrderPricing(staleMapping, "72"), /changed/);
  const oldHistory = order.financial_history as {
    events: Record<string, unknown>[];
  };
  const missingEvents = [
    {
      ...oldHistory.events[0],
      total_amount: "0.00",
      discount_before_tax: "0.00",
    },
    {
      ...oldHistory.events[0],
      sale_id: "gid://shopify/ShippingLineSale/2",
      line_type: "SHIPPING",
      line_item_id: null,
      total_amount: "29.05",
      discount_before_tax: "0.00",
    },
  ];
  order = {
    ...order,
    invoice_reporting: {},
    financial_history: {
      ...(order.financial_history as object),
      event_count: 2,
      events: missingEvents,
    },
  };
  await assert.rejects(
    repo.saveOrderPricing(input("restore_discount"), "72"),
    /no original price/,
  );
  calls.length = 0;
  await repo.saveOrderPricing(input("manual_amount", { amount: "0" }), "72");
  const zero = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.equal(zero.pricingDecision.amount, "0.00");
  assert.equal(zero.pricingDecision.mode, "manual_amount");
  order = { ...order, is_test: true };
  await assert.rejects(repo.saveOrderPricing(input(), "72"), /not found/);
});

test("pricing list omits receipts while selected detail stays fresh, scoped and identical to the full workspace", async (t) => {
  const req = createRequire(__filename);
  const stamp = "2026-10-02T00:00:00Z";
  const row = (id: string, discounted: boolean): OrderRow =>
    ({
      id,
      name: `#${id}`,
      date: "2026-09-10",
      currency: "USD",
      is_test: false,
      payment_status: "paid",
      updated_at: stamp,
      financial_order_updated_at: stamp,
      financial_captured_at: stamp,
      financial_history_version: 1,
      financial_history: {
        version: 1,
        order_id: id,
        order_updated_at: stamp,
        captured_at: stamp,
        complete: true,
        event_count: 1,
        agreement_count: 1,
        events: [
          {
            sale_id: `gid://shopify/ProductSale/${id}`,
            agreement_id: `gid://shopify/OrderAgreement/${id}`,
            happened_at: "2026-09-10T12:00:00Z",
            agreement_reason: "ORDER",
            action_type: "ORDER",
            line_type: "PRODUCT",
            line_item_id: "10",
            quantity: 1,
            currency: "USD",
            total_amount: "80.00",
            tax_amount: "0.00",
            discount_before_tax: discounted ? "20.00" : "0.00",
            discount_after_tax: "0.00",
          },
        ],
      },
    }) as OrderRow;
  const discounted = row("123", true);
  const classifications = new Map<string, ReportClassification>([
    ["123", { channel: "fh_roasted", customerId: "gid://shopify/Customer/1" }],
    ["124", { channel: "ecomm" }],
  ]);
  let snapshot: Snapshot & { classifications?: typeof classifications } = {
    orders: [discounted, row("124", false)],
    items: [
      {
        order_id: "123",
        line_id: "10",
        title: "Coffee",
        variant_title: "5 lb",
      } as never,
    ],
    firstOrderDate: "2024-01-01",
    lastOrderDate: "2026-10-02",
    updatedAt: stamp,
    metadataVersioned: false,
    sourceFiltering: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
    classifications,
  };
  const reads: {
    filters: DbacFilters;
    ordersOnly?: boolean;
    withCategories?: boolean;
    options?: { includeItems?: boolean; orderId?: string };
  }[] = [];
  const itemReads: { sql: string; values?: unknown[] }[] = [];
  const auditReads: OrderRow[] = [];
  const auditMetadata = (order: OrderRow) => ({
    pricingSavedBy: {
      id: "72",
      name: "Pricing Admin",
      email: "pricing@example.test",
    },
    pricingSavedAt: stamp,
    pricingHistory: [
      {
        id: `audit-${order.id}`,
        actor: {
          id: "72",
          name: "Pricing Admin",
          email: "pricing@example.test",
        },
        savedAt: stamp,
        source: `Reviewed ${order.name}`,
        before: { mode: "keep_discount" },
        after: { mode: "default" },
      },
    ],
    pricingHistoryHasMore: false,
  });
  class ChannelError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  }
  const replacements: [string, unknown][] = [
    [
      "../../config/db",
      {
        pool: {
          connect: async () => {
            throw new Error("Read endpoints must use readSnapshot");
          },
          query: async (sql: string, values?: unknown[]) => {
            itemReads.push({ sql, values });
            return {
              rows: snapshot.items.filter(
                (item) => item.order_id === values?.[2],
              ),
            };
          },
        },
      },
    ],
    ["../../repositories/shopifyChannels.repo", { ChannelError }],
    [
      "../../repositories/dbacOrderPricingAudit.repo",
      {
        readOrderPricingAudit: async (order: OrderRow) => {
          auditReads.push(order);
          return auditMetadata(order);
        },
      },
    ],
    [
      "../../repositories/dbacSales.repo",
      {
        readSnapshot: async (
          filters: DbacFilters,
          ordersOnly?: boolean,
          withCategories?: boolean,
          options?: { includeItems?: boolean; orderId?: string },
        ) => {
          reads.push({ filters, ordersOnly, withCategories, options });
          return {
            ...snapshot,
            orders: options?.orderId
              ? snapshot.orders.filter((order) => order.id === options.orderId)
              : snapshot.orders,
            items:
              options?.includeItems === false
                ? []
                : options?.orderId
                  ? snapshot.items.filter(
                      (item) => item.order_id === options.orderId,
                    )
                  : snapshot.items,
          };
        },
      },
    ],
  ];
  for (const [name, value] of replacements) {
    const id = req.resolve(name),
      previous = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (previous) req.cache[id] = previous;
      else delete req.cache[id];
    });
  }
  const repoId = req.resolve("../../repositories/dbacOrderPricing.repo");
  const previousRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (previousRepo) req.cache[repoId] = previousRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacOrderPricing.repo");
  const filters = parseFilters({
    start: "2026-09-01",
    end: "2026-09-30",
    businessChannel: "wholesale",
    dateBasis: "invoice",
    invoiceValues: "true",
    workbookHistory: "false",
  });
  const selected = {
    ...filters,
    businessChannel: "all" as const,
    dateBasis: "sales" as const,
    invoiceValues: false,
    workbookHistory: true,
  };
  const expected = buildOrderPricingReview(snapshot, classifications, selected);
  const list = await repo.getOrderPricingList(filters);
  assert.deepEqual(reads.at(-1), {
    filters: selected,
    ordersOnly: true,
    withCategories: true,
    options: { includeItems: false },
  });
  assert.equal(list.periodSales, expected.periodSales);
  assert.deepEqual(list.channelSales, expected.channelSales);
  assert.deepEqual(
    list.orders.map((order) => order.id),
    ["123"],
  );
  for (const key of ["items", "impactDates", "expectedToken", "options"])
    assert(!Object.hasOwn(list.orders[0], key));
  assert(!Object.hasOwn(list, "initialOrder"));
  assert.equal(itemReads.length, 0);
  assert.equal(
    auditReads.length,
    0,
    "Unprefetched list must not read selected-order history",
  );

  const baseSnapshot = snapshot;
  const missing = row("126", true);
  const missingHistory = missing.financial_history as {
    events: Record<string, unknown>[];
  };
  missing.financial_history = {
    ...missingHistory,
    event_count: 2,
    agreement_count: 2,
    events: [
      ...missingHistory.events.map((event) => ({
        ...event,
        total_amount: "0.00",
        discount_before_tax: "0.00",
      })),
      {
        ...missingHistory.events[0],
        sale_id: "gid://shopify/ShippingLineSale/1262",
        agreement_id: "gid://shopify/OrderAgreement/1262",
        line_type: "SHIPPING",
        line_item_id: null,
        quantity: null,
        total_amount: "29.05",
        discount_before_tax: "0.00",
      },
    ],
  };
  classifications.set("125", { channel: "cpg" });
  classifications.set("126", { channel: "fh_roasted" });
  snapshot = {
    ...snapshot,
    orders: [...snapshot.orders, row("125", true), missing],
    items: [
      ...snapshot.items,
      { order_id: "125", line_id: "10", title: "CPG Coffee" } as never,
      {
        order_id: "126",
        line_id: "10",
        title: "Missing-price coffee",
      } as never,
    ],
  };
  const unprefetched = await repo.getOrderPricingList(filters);
  const options = (query: Record<string, unknown> = {}) =>
    repo.validatePricingListOptions({ prefetch: "true", ...query });
  assert.equal(repo.validatePricingListOptions({}), undefined);
  assert.deepEqual(options(), {
    scope: "all",
    channel: "all",
    orderId: undefined,
  });
  const expectPrefetch = async (
    query: Record<string, unknown>,
    id?: string,
  ) => {
    const count = itemReads.length;
    const auditCount = auditReads.length;
    const expectedList = buildOrderPricingList(
      snapshot,
      classifications,
      selected,
    );
    const completeWorkspace = buildOrderPricingReview(
      snapshot,
      classifications,
      selected,
    );
    const result = await repo.getOrderPricingList(filters, options(query));
    assert.equal(result.periodSales, expectedList.periodSales);
    assert.deepEqual(result.channelSales, expectedList.channelSales);
    assert.deepEqual(result.orders, expectedList.orders);
    if (!id) {
      assert(!Object.hasOwn(result, "initialOrder"));
      assert.equal(itemReads.length, count);
      assert.equal(auditReads.length, auditCount);
      return;
    }
    assert("initialOrder" in result);
    assert.deepEqual(result.initialOrder, {
      ...completeWorkspace.orders.find((order) => order.id === id),
      ...auditMetadata(snapshot.orders.find((order) => order.id === id)!),
    });
    assert.equal(auditReads.length, auditCount + 1);
    assert.equal(
      auditReads.at(-1),
      snapshot.orders.find((order) => order.id === id),
    );
    assert.equal(itemReads.length, count + 1);
    const queryRead = itemReads.at(-1)!;
    assert.deepEqual(queryRead.values, [BRAND, SHOP_DOMAIN, id]);
    assert.match(
      queryRead.sql,
      /WHERE brand_id=\$1 AND shop_domain=\$2 AND order_id=\$3 ORDER BY line_item_id/,
    );
    assert(!queryRead.sql.includes("ANY"));
  };
  await expectPrefetch({}, unprefetched.orders[0].id);
  await expectPrefetch({ reviewChannel: "cpg" }, "125");
  await expectPrefetch({ reviewScope: "missing" }, "126");
  await expectPrefetch(
    { reviewChannel: "fh_roasted", focusOrderId: "123" },
    "123",
  );
  await expectPrefetch({ reviewChannel: "cpg", focusOrderId: "123" }, "125");
  await expectPrefetch({ reviewScope: "missing", reviewChannel: "cpg" });
  await expectPrefetch({ focusOrderId: "999" }, unprefetched.orders[0].id);
  await expectPrefetch({ focusOrderId: "124" }, unprefetched.orders[0].id);
  const beforeReversed = snapshot;
  const cancelled = row("44996", true);
  const cancelledHistory = cancelled.financial_history as {
    events: Record<string, unknown>[];
  };
  const initial = {
    ...cancelledHistory.events[0],
    total_amount: "0.00",
    discount_before_tax: "179.98",
  };
  cancelled.cancelled_at = "2026-09-10T18:00:00Z";
  cancelled.financial_history = {
    ...cancelledHistory,
    event_count: 2,
    agreement_count: 2,
    events: [
      initial,
      {
        ...initial,
        sale_id: "gid://shopify/ProductSale/449962",
        agreement_id: "gid://shopify/OrderAgreement/449962",
        action_type: "RETURN",
        agreement_reason: "REFUND",
        discount_before_tax: "-179.98",
        quantity: -1,
      },
    ],
  };
  const later = { ...row("45015", true), date: "2026-09-12" };
  const unknown = {
    ...row("45020", true),
    date: "2026-09-09",
    financial_history: null,
    discounts: "20.00",
  };
  const negative = { ...row("45016", true), date: "2026-09-11" };
  const negativeHistory = negative.financial_history as {
    events: Record<string, unknown>[];
  };
  negative.financial_history = {
    ...negativeHistory,
    event_count: 2,
    agreement_count: 2,
    events: [
      ...negativeHistory.events,
      {
        ...negativeHistory.events[0],
        sale_id: "gid://shopify/ProductSale/450162",
        agreement_id: "gid://shopify/OrderAgreement/450162",
        action_type: "RETURN",
        agreement_reason: "REFUND",
        total_amount: "-100.00",
        discount_before_tax: "0.00",
        quantity: -1,
      },
    ],
  };
  for (const id of ["44996", "45015", "45020"])
    classifications.set(id, { channel: "fh_roasted" });
  classifications.set("45016", { channel: "cpg" });
  snapshot = { ...snapshot, orders: [cancelled, later, unknown, negative] };
  const reversalList = await repo.getOrderPricingList(filters);
  const cancelledSummary = reversalList.orders.find(
    (order) => order.id === "44996",
  )!;
  assert.equal(cancelledSummary.currentSales, 0);
  assert.equal(cancelledSummary.invoiceAdjustmentAdded, 179.98);
  assert.equal(cancelledSummary.invoiceAdjustmentReversed, 179.98);
  assert.equal(
    reversalList.orders.find((order) => order.id === "45020")!
      .invoiceAdjustmentReversed,
    null,
  );
  assert.equal(
    reversalList.orders.find((order) => order.id === "45016")!.currentSales,
    -20,
  );
  assert.equal(
    reversalList.orders.find((order) => order.id === "45016")!
      .invoiceAdjustmentReversed,
    0,
  );
  await expectPrefetch({}, "45015");
  await expectPrefetch({ reviewScope: "reversed" }, "44996");
  await expectPrefetch(
    {
      reviewScope: "reversed",
      reviewChannel: "fh_roasted",
      focusOrderId: "45015",
    },
    "44996",
  );
  await expectPrefetch({ reviewScope: "reversed", reviewChannel: "cpg" });
  snapshot = { ...snapshot, orders: [later, unknown, negative] };
  await expectPrefetch({ reviewScope: "reversed" });
  snapshot = beforeReversed;
  for (const id of ["44996", "45015", "45016", "45020"])
    classifications.delete(id);
  for (const query of [
    { prefetch: false },
    { prefetch: "false" },
    { prefetch: ["true"] },
    { reviewScope: "discounted" },
    { reviewScope: ["missing"] },
    { reviewScope: ["reversed"] },
    { reviewChannel: "unknown" },
    { reviewChannel: ["cpg"] },
    { focusOrderId: "123 OR 1=1" },
    { focusOrderId: "gid://shopify/Order/123" },
    { focusOrderId: 123 },
    { focusOrderId: "9".repeat(26) },
  ])
    assert.throws(() => options(query), ChannelError);
  snapshot = { ...snapshot, orders: [] };
  await expectPrefetch({});
  snapshot = { ...baseSnapshot, orders: [row("124", false)] };
  await expectPrefetch({});
  snapshot = baseSnapshot;
  classifications.delete("125");
  classifications.delete("126");

  const detail = await repo.getOrderPricingOrder(filters, "123");
  assert.deepEqual(reads.at(-1), {
    filters: selected,
    ordersOnly: true,
    withCategories: true,
    options: { orderId: "123" },
  });
  assert.deepEqual(detail, {
    filters: selected,
    order: { ...expected.orders[0], ...auditMetadata(discounted) },
  });
  assert.equal(detail.order.items[0].title, "Coffee · 5 lb");
  assert.match(detail.order.expectedToken, /^[a-f0-9]{64}$/);
  assert.deepEqual(await repo.getOrderPricingOrder(filters, "123"), detail);
  assert.equal(
    reads.filter((read) => read.options?.orderId === "123").length,
    2,
    "Opening a detail must obtain fresh evidence each time",
  );
  const beforeRefresh = snapshot;
  const history = discounted.financial_history as {
    events: Record<string, unknown>[];
  };
  snapshot = {
    ...snapshot,
    orders: [
      {
        ...discounted,
        financial_history: {
          ...history,
          events: history.events.map((event) => ({
            ...event,
            total_amount: "70.00",
            discount_before_tax: "30.00",
          })),
        },
      },
    ],
  };
  const refreshed = await repo.getOrderPricingOrder(filters, "123");
  assert.equal(refreshed.order.currentSales, 70);
  assert.notEqual(refreshed.order.expectedToken, detail.order.expectedToken);
  snapshot = beforeRefresh;

  for (const id of ["999", "124"])
    await assert.rejects(
      repo.getOrderPricingOrder(filters, id),
      (error: unknown) => error instanceof ChannelError && error.status === 404,
    );
  snapshot = { ...snapshot, orders: [{ ...discounted, is_test: true }] };
  await assert.rejects(
    repo.getOrderPricingOrder(filters, "123"),
    (error: unknown) => error instanceof ChannelError && error.status === 404,
  );
  snapshot = {
    ...snapshot,
    orders: [
      {
        ...discounted,
        invoice_reporting: {
          workbookExclusion: {
            version: 1,
            orderId: discounted.id,
            customerId: classifications.get(discounted.id)!.customerId,
            channel: "fh_roasted",
            scope: "invoice_values",
            reason: "absent_from_reviewed_workbook",
            coverageStart: "2024-12-29",
            cutoff: "2026-10-02",
            reportingDate: discounted.date,
            source: `workbook:${"a".repeat(64)}`,
          },
        },
      },
    ],
  };
  assert.deepEqual((await repo.getOrderPricingList(filters)).orders, []);
  await assert.rejects(
    repo.getOrderPricingOrder(filters, "123"),
    (error: unknown) => error instanceof ChannelError && error.status === 404,
  );
  assert.equal(repo.validatePricingOrderId("123"), "123");
  assert.equal(repo.validatePricingOrderId("9".repeat(25)), "9".repeat(25));
  for (const id of [
    undefined,
    null,
    123,
    ["123"],
    "",
    " 123",
    "123 ",
    "-1",
    "1.2",
    "gid://shopify/Order/123",
    "123 OR true",
    "9".repeat(26),
  ])
    assert.throws(() => repo.validatePricingOrderId(id), ChannelError);

  for (const unavailable of [
    { classifications: undefined },
    { invoiceReportingAvailable: false },
    { financialAccounting: false },
  ]) {
    const available = snapshot;
    snapshot = { ...snapshot, ...unavailable };
    for (const load of [
      () => repo.getOrderPricingList(filters),
      () => repo.getOrderPricingOrder(filters, "123"),
    ])
      await assert.rejects(
        load(),
        (error: unknown) =>
          error instanceof ChannelError && error.status === 503,
      );
    snapshot = available;
  }
});
