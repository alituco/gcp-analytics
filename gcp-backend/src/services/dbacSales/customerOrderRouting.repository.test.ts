import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { customerOrderRoutingToken } from "./customerOrderRouting";
import {
  classify,
  type Evidence,
  type State,
  type Override,
} from "../shopifyChannels/classifier";
import {
  ongoingReviewHash,
  ongoingReviewState,
  ongoingReviewToken,
} from "./ongoingReview";
import type { OrderRow } from "./summary";
import type { FiscalPeriod } from "./fiscalPeriods";

const stamp = "2026-10-08T12:00:00Z";
const actor = { id: "72", name: "Review Admin", email: "review@example.test" };
const customerId = "gid://shopify/Customer/17";
const calendar: FiscalPeriod[] = [
  {
    key: "2026-P9",
    year: 2026,
    number: 9,
    start: "2026-09-07",
    end: "2026-10-04",
  },
];
function fixture() {
  const events = [
    {
      sale_id: "gid://shopify/Sale/1",
      agreement_id: "gid://shopify/SalesAgreement/1",
      happened_at: "2026-09-10T12:00:00Z",
      agreement_reason: "ORDER",
      action_type: "ORDER",
      line_type: "PRODUCT",
      line_item_id: "10",
      quantity: 1,
      currency: "USD",
      total_amount: "100.00",
      tax_amount: "0.00",
      discount_before_tax: "0.00",
      discount_after_tax: "0.00",
    },
  ];
  const order = {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    payment_status: "paid",
    fulfillment_status: "fulfilled",
    cancelled_at: null,
    updated_at: stamp,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_history_version: 1,
    financial_history: {
      version: 1,
      order_id: "123",
      order_updated_at: stamp,
      captured_at: stamp,
      complete: true,
      event_count: 1,
      agreement_count: 1,
      events,
    },
    invoice_reporting: {
      retainedEvidence: "Keep this",
      ongoingReview: { reason: "Keep this too" },
      pricingDecision: { saved: "Do not change" },
      workbookExclusion: {
        version: 1,
        orderId: "123",
        customerId,
        channel: "wholesale",
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2024-12-29",
        cutoff: "2026-10-02",
        reportingDate: "2026-09-10",
        source: `workbook:${"a".repeat(64)}`,
      },
    },
  } as OrderRow;
  const evidence: Evidence = {
    orderId: "123",
    orderNumber: "#123",
    date: order.date,
    customerId,
    customerName: "Buyer",
    company: null,
    identityPresent: true,
    shipping: null,
    billing: null,
    customerTags: [],
    orderTags: [],
    productTitles: ["Coffee"],
    merchandiseValue: 100,
    netMerchandise: 100,
    identityUpdated: stamp,
    financialUpdated: stamp,
  };
  const state: State = {
    revision: 7,
    accounts: new Map([
      [
        "company-one",
        {
          id: "company-one",
          name: "Company One",
          channel: "wholesale",
          requireReview: false,
          revision: 1,
          source: "admin",
        },
      ],
    ]),
    bindings: new Map([
      [
        customerId,
        {
          customerId,
          accountId: "company-one",
          channel: null,
          requireReview: false,
          acceptedSignals: [],
          source: "admin",
        },
      ],
    ]),
    overrides: new Map([
      ["123", { orderId: "123", accountId: "company-one", channel: "cpg" }],
    ]),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
  return { order, evidence, state };
}

test("order routing is shop-scoped, atomic, stale-guarded and audited without changing customer, company or pricing decisions", async (t) => {
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  let { order, evidence, state } = fixture();
  let periods = calendar,
    failAudit = false,
    failReviewAudit = false,
    serialFailure = false;
  let stagedReporting: unknown,
    stagedOverride: Override | null,
    stagedRevision = state.revision;
  let mutated = false;
  const audits: unknown[][] = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.startsWith("BEGIN")) {
        stagedReporting = structuredClone(order.invoice_reporting);
        stagedOverride = structuredClone(state.overrides.get(order.id) ?? null);
        stagedRevision = state.revision;
        mutated = false;
      }
      if (sql.includes("SELECT revision")) {
        if (serialFailure)
          throw Object.assign(new Error("Concurrent write"), { code: "40001" });
        return { rows: [{ revision: state.revision }] };
      }
      if (sql.includes("FROM serving.shopify_orders"))
        return {
          rows: values?.[2] === order.id ? [structuredClone(order)] : [],
        };
      if (sql.includes("FROM serving.shopify_order_items")) return { rows: [] };
      if (sql.includes("FROM app_shopify_channels.audit")) return { rows: [] };
      if (sql.startsWith("DELETE FROM app_shopify_channels.order_overrides")) {
        stagedOverride = null;
        mutated = true;
      }
      if (sql.startsWith("INSERT INTO app_shopify_channels.order_overrides")) {
        stagedOverride = {
          orderId: String(values![1]),
          accountId: null,
          channel: values![2] as Override["channel"],
        };
        mutated = true;
      }
      if (sql.startsWith("UPDATE serving.shopify_orders")) {
        stagedReporting = JSON.parse(String(values![0]));
        mutated = true;
      }
      if (sql.startsWith("UPDATE app_shopify_channels.revisions"))
        stagedRevision = Number(values![0]);
      if (sql.startsWith("INSERT INTO app_shopify_channels.audit")) {
        if (failAudit || (failReviewAudit && values?.[3] === "ongoing_review"))
          throw new Error("Audit unavailable");
        audits.push(values!);
      }
      if (sql === "COMMIT" && mutated) {
        order.invoice_reporting = stagedReporting;
        state.revision = stagedRevision;
        if (stagedOverride!) state.overrides.set(order.id, stagedOverride!);
        else state.overrides.delete(order.id);
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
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
        loadChannelState: async () => structuredClone(state),
        loadEvidence: async (_client: unknown, ids: string[]) =>
          ids.includes(order.id) ? [evidence] : [],
      },
    ],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      { readDbacFiscalPeriods: async () => periods },
    ],
  ] as [string, unknown][]) {
    const id = req.resolve(name),
      old = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (old) req.cache[id] = old;
      else delete req.cache[id];
    });
  }
  const repoId = req.resolve(
      "../../repositories/dbacCustomerOrderRouting.repo",
    ),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacCustomerOrderRouting.repo");
  const input = (
    mode: "customer" | "channel" | "exclude" | "restore" = "channel",
  ) =>
    repo.validateCustomerOrderRouting({
      orderId: order.id,
      expectedToken: customerOrderRoutingToken(order, evidence, state, periods),
      mode,
      ...(mode === "channel" ? { channel: "ecomm" } : {}),
      ...(mode === "restore"
        ? {
            reviewExpectedToken: ongoingReviewToken(
              order,
              classify(evidence, state),
            ),
          }
        : {}),
      reason: "  Confirmed personal purchase  ",
      actor: { id: "forged" },
      accountId: "forged",
    });
  const writes = () =>
    calls.filter(({ sql }) => /^(?:UPDATE|INSERT|DELETE)\b/.test(sql));

  await t.test(
    "invalid input cannot select Unclassified, inject IDs, omit preview or reason, or change unsupported modes",
    () => {
      for (const body of [
        {},
        { ...input(), orderId: "123 OR TRUE" },
        { ...input(), orderId: "9".repeat(26) },
        { ...input(), expectedToken: "bad" },
        { ...input(), mode: "include" },
        { ...input(), mode: "channel", channel: "unclassified" },
        { ...input(), channel: null },
        { ...input(), reason: " " },
        { ...input("exclude"), reviewExpectedToken: "bad" },
        { ...input("exclude"), reviewExpectedToken: null },
        { ...input(), reviewExpectedToken: "a".repeat(64) },
        { ...input("customer"), reviewExpectedToken: "a".repeat(64) },
        { ...input("restore"), reviewExpectedToken: undefined },
        { ...input("restore"), reviewExpectedToken: null },
        { ...input("restore"), reviewExpectedToken: "bad" },
      ])
        assert.throws(
          () => repo.validateCustomerOrderRouting(body),
          ChannelError,
        );
      assert.equal(input().reason, "Confirmed personal purchase");
      assert.equal((input() as Record<string, unknown>).actor, undefined);
      assert.equal((input() as Record<string, unknown>).accountId, undefined);
    },
  );
  await t.test(
    "GET is read-only and returns server-computed destinations and existing customer details",
    async () => {
      calls.length = 0;
      const result = await repo.getCustomerOrderRouting(order.id);
      assert.equal(result.order.id, order.id);
      assert.equal(result.routing.mode, "channel");
      assert.equal(result.routing.channel, "cpg");
      assert.equal(result.routing.inherited.accountName, "Company One");
      assert.deepEqual(Object.keys(result.routing.scenarios), [
        "customer",
        "exclude",
        "restore",
        "ecomm",
        "wholesale",
        "fh_roasted",
        "cpg",
      ]);
      assert.equal(result.routing.scenarios.customer.sales, 0);
      assert.equal(result.routing.scenarios.ecomm.sales, 100);
      assert.equal(result.expectedToken, input().expectedToken);
      assert.equal(
        calls[0].sql,
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      assert.equal(writes().length, 0);
      const history = calls.find(({ sql }) =>
        sql.includes("FROM app_shopify_channels.audit"),
      )!;
      assert.deepEqual(history.values, [
        "dunn-brothers-coffee.myshopify.com",
        "123",
      ]);
      assert(
        history.sql.includes(
          "'customer_order_routing','sales_inclusion','workbook_review','order'",
        ),
      );
      assert(history.sql.includes("a.action='order'"));
      assert.equal(calls.at(-1)?.sql, "COMMIT");
    },
  );
  await t.test(
    "channel mode sets a null-company order override and explicit include; actor and sibling evidence remain intact",
    async () => {
      calls.length = 0;
      const before = structuredClone(
        order.invoice_reporting as Record<string, unknown>,
      );
      const saved = await repo.saveCustomerOrderRouting(input(), actor);
      assert.deepEqual(saved, {
        saved: true,
        orderId: "123",
        mode: "channel",
        channel: "ecomm",
        revision: 8,
      });
      assert.deepEqual(state.overrides.get(order.id), {
        orderId: "123",
        accountId: null,
        channel: "ecomm",
      });
      const after = order.invoice_reporting as Record<string, unknown>;
      for (const key of Object.keys(before))
        assert.deepEqual(after[key], before[key]);
      assert.deepEqual(
        (after.salesInclusion as { actor: unknown }).actor,
        actor,
      );
      assert.equal((after.salesInclusion as { mode: string }).mode, "include");
      const mutation = calls.find(({ sql }) =>
        sql.startsWith("UPDATE serving.shopify_orders"),
      )!;
      assert.deepEqual(mutation.values?.slice(1), [
        "dunn_brothers",
        "dunn-brothers-coffee.myshopify.com",
        "123",
      ]);
      assert.equal(audits.at(-1)?.[2], actor.id);
      assert.equal(audits.at(-1)?.[3], "customer_order_routing");
      assert.deepEqual(JSON.parse(String(audits.at(-1)?.[6])).actor, actor);
      assert.equal(
        JSON.parse(String(audits.at(-1)?.[5])).override.channel,
        "cpg",
      );
      assert(
        !writes().some(({ sql }) =>
          /customer_links|accounts|review_resolutions/.test(sql),
        ),
      );
      assert(
        calls
          .find(({ sql }) => sql.includes("SELECT revision"))
          ?.sql.includes("FOR UPDATE"),
      );
      assert(
        calls
          .find(({ sql }) => sql.includes("FROM serving.shopify_orders"))
          ?.sql.includes("FOR UPDATE"),
      );
      assert.equal(calls.at(-1)?.sql, "COMMIT");
    },
  );
  await t.test(
    "exclude retains an override and customer restores inherited classification and historical exclusion",
    async () => {
      calls.length = 0;
      await repo.saveCustomerOrderRouting(input("exclude"), actor);
      assert.equal(state.overrides.get(order.id)?.channel, "ecomm");
      assert(!writes().some(({ sql }) => sql.includes("order_overrides")));
      assert.equal(
        (order.invoice_reporting as { salesInclusion: { mode: string } })
          .salesInclusion.mode,
        "exclude",
      );
      calls.length = 0;
      await repo.saveCustomerOrderRouting(input("customer"), actor);
      assert.equal(state.overrides.has(order.id), false);
      assert.equal(
        (order.invoice_reporting as Record<string, unknown>).salesInclusion,
        undefined,
      );
      assert.equal(
        (await repo.getCustomerOrderRouting(order.id)).order.currentSales,
        0,
      );
      assert.equal(state.bindings.get(customerId)?.accountId, "company-one");
    },
  );
  await t.test(
    "stale mappings, stale financials and concurrent transactions cannot write",
    async () => {
      for (const changed of ["mapping", "order", "concurrency"] as const) {
        const before = input();
        if (changed === "mapping")
          state.accounts.set("company-one", {
            ...state.accounts.get("company-one")!,
            channel: "cpg",
          });
        if (changed === "order") order.payment_status = "refunded";
        serialFailure = changed === "concurrency";
        calls.length = 0;
        await assert.rejects(
          repo.saveCustomerOrderRouting(before, actor),
          (error: unknown) =>
            error instanceof ChannelError && error.status === 409,
        );
        assert.equal(writes().length, 0);
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
        serialFailure = false;
      }
    },
  );
  await t.test(
    "audit failure rolls back both override and inclusion together",
    async () => {
      const before = {
        state: structuredClone(state),
        order: structuredClone(order),
      };
      failAudit = true;
      calls.length = 0;
      await assert.rejects(
        repo.saveCustomerOrderRouting(input(), actor),
        /Audit unavailable/,
      );
      assert.deepEqual(state, before.state);
      assert.deepEqual(order, before.order);
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      failAudit = false;
    },
  );
  await t.test(
    "unknown financials block included destinations but exclusion and inherited historical exclusion remain safe",
    async () => {
      ({ order, evidence, state } = fixture());
      order.financial_history_version = null;
      calls.length = 0;
      await assert.rejects(
        repo.saveCustomerOrderRouting(input(), actor),
        /Complete financial history/,
      );
      assert.equal(writes().length, 0);
      await repo.saveCustomerOrderRouting(input("exclude"), actor);
      await repo.saveCustomerOrderRouting(input("customer"), actor);
      assert.equal(state.overrides.has(order.id), false);
    },
  );
  await t.test(
    "test orders and missing fiscal periods cannot be routed",
    async () => {
      order.is_test = true;
      await assert.rejects(
        repo.getCustomerOrderRouting(order.id),
        /Order not found/,
      );
      order.is_test = false;
      periods = [];
      calls.length = 0;
      await assert.rejects(
        repo.saveCustomerOrderRouting(input(), actor),
        /fiscal calendar/,
      );
      assert.equal(writes().length, 0);
    },
  );

  const resetReviewOrder = (alreadyReviewed = false) => {
    ({ order, evidence, state } = fixture());
    order.date = "2026-10-06";
    (
      order.financial_history as { events: { happened_at: string }[] }
    ).events[0].happened_at = "2026-10-06T12:00:00Z";
    evidence.date = order.date;
    state.overrides.delete(order.id);
    state.overrides.set("456", {
      orderId: "456",
      accountId: null,
      channel: "cpg",
    });
    state.bindings.set(customerId, {
      ...state.bindings.get(customerId)!,
      requireReview: true,
    });
    periods = [
      {
        key: "2026-P10",
        year: 2026,
        number: 10,
        start: "2026-10-05",
        end: "2026-11-08",
      },
    ];
    failAudit = false;
    failReviewAudit = false;
    serialFailure = false;
    if (alreadyReviewed)
      order.invoice_reporting = {
        ...(order.invoice_reporting as object),
        ongoingReview: {
          version: 1,
          orderId: order.id,
          mode: "dismiss",
          revision: 6,
          reason: "Previously reviewed this order",
          actor,
          savedAt: stamp,
          evidenceHash: ongoingReviewHash(order, classify(evidence, state)),
        },
      };
  };
  const reviewInput = () =>
    repo.validateCustomerOrderRouting({
      ...input("exclude"),
      reviewExpectedToken: ongoingReviewToken(order, classify(evidence, state)),
    });

  await t.test(
    "excluding and marking reviewed is atomic for pending and previously reviewed flags",
    async () => {
      for (const alreadyReviewed of [false, true]) {
        resetReviewOrder(alreadyReviewed);
        const before = structuredClone({ order, state });
        const draft = reviewInput();
        calls.length = 0;
        const result = await repo.saveCustomerOrderRouting(draft, actor);
        assert.equal(result.reviewed, true);
        const reporting = order.invoice_reporting as Record<string, unknown>;
        assert.equal(
          (reporting.salesInclusion as { mode: string }).mode,
          "exclude",
        );
        const decision = reporting.ongoingReview as {
          mode: string;
          actor: unknown;
          evidenceHash: string;
          revision: number;
        };
        assert.equal(decision.mode, "dismiss");
        assert.deepEqual(decision.actor, actor);
        assert.equal(decision.revision, result.revision);
        assert.equal(
          decision.evidenceHash,
          ongoingReviewHash(order, classify(evidence, state)),
        );
        assert.equal(
          ongoingReviewState(order, classify(evidence, state)).state,
          "reviewed",
        );
        for (const key of [
          "pricingDecision",
          "workbookExclusion",
          "retainedEvidence",
        ])
          assert.deepEqual(
            reporting[key],
            (before.order.invoice_reporting as Record<string, unknown>)[key],
          );
        assert.deepEqual(
          order.financial_history,
          before.order.financial_history,
        );
        assert.deepEqual(state.bindings, before.state.bindings);
        assert.deepEqual(state.accounts, before.state.accounts);
        assert.deepEqual(state.overrides, before.state.overrides);
        const insertedAudits = calls.filter(({ sql }) =>
          sql.startsWith("INSERT INTO app_shopify_channels.audit"),
        );
        assert.deepEqual(
          insertedAudits.map((call) => call.values?.[3]),
          ["customer_order_routing", "ongoing_review"],
        );
        assert(
          insertedAudits.every(
            (call) =>
              call.values?.[1] === result.revision &&
              call.values?.[2] === actor.id,
          ),
        );
        assert.equal(
          JSON.parse(String(insertedAudits[1].values?.[6])).mode,
          "dismiss",
        );
        assert.equal(
          JSON.parse(String(insertedAudits[1].values?.[6])).salesAction,
          "exclude",
        );
        assert.equal(calls.at(-1)?.sql, "COMMIT");
      }
    },
  );

  await t.test(
    "stale review tokens, stale routing previews and no-longer-eligible flags cannot exclude and review",
    async () => {
      for (const changed of [
        "wrong-review",
        "review",
        "routing",
        "ineligible",
      ] as const) {
        resetReviewOrder();
        let draft = reviewInput();
        if (changed === "wrong-review")
          draft = { ...draft, reviewExpectedToken: "0".repeat(64) };
        if (changed === "review")
          order.invoice_reporting = {
            ...(order.invoice_reporting as object),
            ongoingReview: { mode: "reopen", revision: 8 },
          };
        if (changed === "routing")
          state.accounts.set("company-one", {
            ...state.accounts.get("company-one")!,
            name: "Changed name",
          });
        if (changed === "ineligible") {
          state.bindings.set(customerId, {
            ...state.bindings.get(customerId)!,
            requireReview: false,
          });
          draft = reviewInput();
        }
        calls.length = 0;
        await assert.rejects(
          repo.saveCustomerOrderRouting(draft, actor),
          (error: unknown) =>
            error instanceof ChannelError && error.status === 409,
        );
        assert.equal(writes().length, 0);
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      }
    },
  );

  await t.test(
    "failure on the second review audit rolls back the exclusion and review together",
    async () => {
      resetReviewOrder(true);
      const before = structuredClone({ order, state });
      const draft = reviewInput();
      failReviewAudit = true;
      calls.length = 0;
      await assert.rejects(
        repo.saveCustomerOrderRouting(draft, actor),
        /Audit unavailable/,
      );
      assert.deepEqual(order, before.order);
      assert.deepEqual(state, before.state);
      assert.equal(
        calls.filter(({ sql }) =>
          sql.startsWith("INSERT INTO app_shopify_channels.audit"),
        ).length,
        2,
      );
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
    },
  );

  await t.test(
    "undoing an exclusion restores inclusion and reopens its flag in one audited transaction",
    async () => {
      resetReviewOrder();
      await repo.saveCustomerOrderRouting(reviewInput(), actor);
      const before = structuredClone({ order, state });
      const preview = await repo.getCustomerOrderRouting(order.id);
      assert.equal(preview.routing.mode, "exclude");
      assert.equal(preview.routing.scenarios.restore.included, true);
      assert.equal(preview.routing.scenarios.restore.sales, 100);
      calls.length = 0;
      const result = await repo.saveCustomerOrderRouting(
        input("restore"),
        actor,
      );
      assert.equal(result.reviewed, false);
      assert.equal(result.mode, "restore");
      const reporting = order.invoice_reporting as Record<string, unknown>;
      assert.equal(reporting.salesInclusion, undefined);
      const decision = reporting.ongoingReview as {
        mode: string;
        actor: unknown;
        reason: string;
        evidenceHash: string;
      };
      assert.equal(decision.mode, "reopen");
      assert.deepEqual(decision.actor, actor);
      assert.equal(decision.reason, "Confirmed personal purchase");
      assert.equal(
        decision.evidenceHash,
        ongoingReviewHash(order, classify(evidence, state)),
      );
      const review = ongoingReviewState(order, classify(evidence, state));
      assert.equal(review.state, "pending");
      assert.equal(review.stale, false);
      assert.equal(review.visible, true);
      const after = await repo.getCustomerOrderRouting(order.id);
      assert.equal(after.routing.mode, "customer");
      assert.equal(after.order.currentSales, 100);
      for (const [key, value] of Object.entries(
        before.order.invoice_reporting as Record<string, unknown>,
      ))
        if (!["salesInclusion", "ongoingReview"].includes(key))
          assert.deepEqual(reporting[key], value);
      assert.deepEqual(order.financial_history, before.order.financial_history);
      assert.deepEqual(state.bindings, before.state.bindings);
      assert.deepEqual(state.accounts, before.state.accounts);
      assert.deepEqual(state.overrides, before.state.overrides);
      assert(!writes().some(({ sql }) => sql.includes("order_overrides")));
      const inserted = calls.filter(({ sql }) =>
        sql.startsWith("INSERT INTO app_shopify_channels.audit"),
      );
      assert.equal(inserted.length, 2);
      assert(inserted.every((entry) => entry.values?.[1] === result.revision));
      const audit = JSON.parse(String(inserted[1].values?.[6]));
      assert.equal(audit.mode, "reopen");
      assert.equal(audit.salesAction, "restore");
      assert.deepEqual(audit.actor, actor);
    },
  );

  await t.test(
    "restoring an excluded order preserves its own channel override and unrelated financial decisions",
    async () => {
      resetReviewOrder();
      state.overrides.set(order.id, {
        orderId: order.id,
        accountId: null,
        channel: "cpg",
      });
      order.invoice_reporting = {
        ...(order.invoice_reporting as object),
        shippingDecision: { amount: "15.00", reason: "Keep shipping" },
      };
      await repo.saveCustomerOrderRouting(input("exclude"), actor);
      const before = structuredClone({ order, state });
      const result = await repo.getCustomerOrderRouting(order.id);
      assert.equal(result.routing.scenarios.restore.channel, "cpg");
      assert.equal(result.routing.scenarios.customer.channel, "unclassified");
      calls.length = 0;
      const saved = await repo.saveCustomerOrderRouting(
        input("restore"),
        actor,
      );
      assert.equal(saved.channel, "cpg");
      assert.equal(saved.reviewed, false);
      assert.deepEqual(state.overrides, before.state.overrides);
      assert.deepEqual(state.bindings, before.state.bindings);
      assert(!writes().some(({ sql }) => sql.includes("order_overrides")));
      const reporting = order.invoice_reporting as Record<string, unknown>;
      for (const key of [
        "pricingDecision",
        "shippingDecision",
        "workbookExclusion",
      ])
        assert.deepEqual(
          reporting[key],
          (before.order.invoice_reporting as Record<string, unknown>)[key],
        );
    },
  );

  await t.test(
    "restore rejects stale previews, changed review evidence, already-included orders and incomplete included financials before writing",
    async () => {
      for (const changed of [
        "routing",
        "review",
        "wrong-review",
        "already-included",
        "incomplete",
      ] as const) {
        resetReviewOrder();
        await repo.saveCustomerOrderRouting(reviewInput(), actor);
        let draft = input("restore");
        if (changed === "routing")
          state.accounts.set("company-one", {
            ...state.accounts.get("company-one")!,
            name: "Changed company",
          });
        if (changed === "review")
          order.invoice_reporting = {
            ...(order.invoice_reporting as object),
            ongoingReview: { mode: "reopen", revision: 99 },
          };
        if (changed === "wrong-review")
          draft = { ...draft, reviewExpectedToken: "0".repeat(64) };
        if (changed === "already-included") {
          delete (order.invoice_reporting as Record<string, unknown>)
            .salesInclusion;
          draft = input("restore");
        }
        if (changed === "incomplete") {
          order.financial_history_version = null;
          draft = input("restore");
        }
        const before = structuredClone({ order, state });
        calls.length = 0;
        await assert.rejects(
          repo.saveCustomerOrderRouting(draft, actor),
          (error: unknown) =>
            error instanceof ChannelError && error.status === 409,
        );
        assert.equal(writes().length, 0);
        assert.deepEqual(order, before.order);
        assert.deepEqual(state, before.state);
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      }
    },
  );

  await t.test(
    "a failed reopen audit rolls back both restored inclusion and reopened flag",
    async () => {
      resetReviewOrder();
      await repo.saveCustomerOrderRouting(reviewInput(), actor);
      const before = structuredClone({ order, state });
      const draft = input("restore");
      failReviewAudit = true;
      calls.length = 0;
      await assert.rejects(
        repo.saveCustomerOrderRouting(draft, actor),
        /Audit unavailable/,
      );
      assert.deepEqual(order, before.order);
      assert.deepEqual(state, before.state);
      assert.equal(
        calls.filter(({ sql }) =>
          sql.startsWith("INSERT INTO app_shopify_channels.audit"),
        ).length,
        2,
      );
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
    },
  );
});
