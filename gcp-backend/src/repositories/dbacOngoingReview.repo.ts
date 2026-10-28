import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { classifyOrders, ChannelError } from "./shopifyChannels.repo";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { reportingThrough } from "../services/dbacSales/reportingCutoff";
import { buildCustomerOrderReview } from "../services/dbacSales/customerOrderReview";
import {
  ONGOING_REVIEW_START,
  ongoingReporting,
  ongoingReviewCandidate,
  ongoingReviewHash,
  ongoingReviewState,
  ongoingReviewToken,
  type OngoingReviewDecision,
  type OngoingReviewReason,
} from "../services/dbacSales/ongoingReview";
import type { WorkbookReviewActor } from "../services/dbacSales/workbookExclusions";
import type { OrderRow, ItemRow } from "../services/dbacSales/summary";
import type { FiscalPeriod } from "../services/dbacSales/fiscalPeriods";

const MAX_REVIEW_ORDERS = 10000;
const ORDER_COLUMNS = `order_id AS id,order_name AS name,order_date::text AS date,currency,is_test,cancelled_at::text,financial_status AS payment_status,fulfillment_status,
  updated_at::text,financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,invoice_reporting,
  financial_first_event_date::text,financial_last_event_date::text`;

export function validateOngoingOrderId(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,25}$/.test(value))
    throw new ChannelError("Choose a valid order.");
  return value;
}
export function validateOngoingReview(body: unknown) {
  const value = body as Record<string, unknown> | null;
  const orderId = validateOngoingOrderId(value?.orderId);
  if (
    typeof value?.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedToken)
  )
    throw new ChannelError("Reload the order before saving.");
  if (value.mode !== "dismiss" && value.mode !== "reopen")
    throw new ChannelError("Choose keep as E-commerce or reopen review.");
  if (
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.trim().length > 500
  )
    throw new ChannelError("Add a reason (3–500 characters).");
  return {
    orderId,
    expectedToken: value.expectedToken,
    mode: value.mode as "dismiss" | "reopen",
    reason: value.reason.trim(),
  };
}
async function readOrder(client: PoolClient, id: string, lock = false) {
  const result = await client.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM serving.shopify_orders
    WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3${lock ? " FOR UPDATE" : ""}`,
    [BRAND, SHOP_DOMAIN, id],
  );
  const order = result.rows[0];
  if (
    !order ||
    order.is_test ||
    order.date < ONGOING_REVIEW_START ||
    order.date > reportingThrough()
  )
    throw new ChannelError("New order not found.", 404);
  return order;
}
async function transaction<T>(
  write: boolean,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(
      `BEGIN ISOLATION LEVEL REPEATABLE READ${write ? "" : " READ ONLY"}`,
    );
    await client.query("SET LOCAL statement_timeout='25s'");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((error as { code?: string }).code === "40001")
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    if (["42P01", "3F000", "42501"].includes((error as { code: string }).code))
      throw new ChannelError(
        "New order review is unavailable in this database.",
        503,
      );
    throw error;
  } finally {
    client.release();
  }
}

export function getOngoingReview() {
  return transaction(false, async (client) => {
    const endDate = reportingThrough();
    const result = await client.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM serving.shopify_orders
      WHERE brand_id=$1 AND shop_domain=$2 AND is_test IS NOT TRUE
      AND order_date >= $3::date AND order_date <= $4::date
      ORDER BY order_date DESC,order_id DESC LIMIT ${MAX_REVIEW_ORDERS + 1}`,
      [BRAND, SHOP_DOMAIN, ONGOING_REVIEW_START, endDate],
    );
    if (result.rows.length > MAX_REVIEW_ORDERS)
      throw new ChannelError(
        "Too many new orders to review. Contact an administrator.",
        422,
      );
    const classifications = await classifyOrders(
      result.rows.map((order) => order.id),
      client,
    );
    const calendar = await readDbacFiscalPeriods(client);
    type Entry = {
      id: string;
      number: string;
      date: string;
      customerId: string | null;
      customer: string;
      merchandiseValue: number | null;
      sales: number | null;
      currency: string | null;
      state: "pending" | "reviewed";
      decision: OngoingReviewDecision | null;
      financialComplete: boolean;
      stale: boolean;
      rule: "high_value_unmapped" | "category_review";
      why: string;
      reasons: string[];
      reasonDetails: OngoingReviewReason[];
      inclusionState: "included" | "excluded";
    };
    const groups = new Map<
      string,
      FiscalPeriod & {
        pendingCount: number;
        reviewedCount: number;
        orders: Entry[];
      }
    >();
    let pendingCount = 0,
      reviewedCount = 0,
      incompleteCount = 0;
    for (const order of result.rows) {
      const classification = classifications.get(order.id);
      const state = ongoingReviewState(order, classification);
      if (
        ongoingReviewCandidate(order, classification) &&
        state.merchandiseValue === null
      )
        incompleteCount++;
      if (!state.visible) continue;
      const period = calendar.find(
        (p) => order.date >= p.start && order.date <= p.end,
      );
      if (!period)
        throw new ChannelError(
          "The fiscal calendar is missing a new order's period.",
          503,
        );
      const receipt = buildCustomerOrderReview(order, [], classification, []);
      const group = groups.get(period.key) ?? {
        ...period,
        pendingCount: 0,
        reviewedCount: 0,
        orders: [],
      };
      group.orders.push({
        id: order.id,
        number: order.name ?? order.id,
        date: order.date,
        customerId: classification?.customerId ?? null,
        customer: receipt.order.customer,
        merchandiseValue: state.merchandiseValue,
        sales: receipt.order.currentSales,
        currency: order.currency,
        state: state.state,
        decision: state.decision,
        financialComplete: receipt.order.financialComplete,
        stale: state.stale,
        rule: state.rule,
        why: state.why,
        reasons: state.reasons,
        reasonDetails: state.reasonDetails,
        inclusionState: receipt.state,
      });
      if (state.state === "pending") {
        group.pendingCount++;
        pendingCount++;
      } else {
        group.reviewedCount++;
        reviewedCount++;
      }
      groups.set(period.key, group);
    }
    return {
      startDate: ONGOING_REVIEW_START,
      endDate,
      pendingCount,
      reviewedCount,
      incompleteCount,
      periods: [...groups.values()].sort((a, b) =>
        b.start.localeCompare(a.start),
      ),
    };
  });
}

export function getOngoingOrderReview(orderId: string) {
  return transaction(false, async (client) => {
    const order = await readOrder(client, orderId);
    const classification = (await classifyOrders([orderId], client)).get(
      orderId,
    );
    const items = await client.query<ItemRow>(
      `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items
      WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 ORDER BY line_item_id`,
      [BRAND, SHOP_DOMAIN, orderId],
    );
    const calendar = await readDbacFiscalPeriods(client);
    const receipt = buildCustomerOrderReview(
      order,
      items.rows,
      classification,
      calendar,
    );
    const state = ongoingReviewState(order, classification);
    const customer = classification?.customerId
      ? await client.query<{ present: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM shopify_identity.customers WHERE shop_domain=$1 AND entity_id=$2) AS present",
          [SHOP_DOMAIN, classification.customerId],
        )
      : null;
    const history = await client.query<{
      id: string;
      mode: "dismiss" | "reopen";
      salesAction: "exclude" | "restore" | null;
      reason: string;
      actor: WorkbookReviewActor;
      savedAt: string;
    }>(
      `SELECT a.id::text,a.after_value->>'mode' AS mode,a.after_value->>'salesAction' AS "salesAction",a.reason,a.after_value->'actor' AS actor,a.created_at::text AS "savedAt"
      FROM app_shopify_channels.audit a WHERE a.shop_domain=$1 AND a.action='ongoing_review'
      AND a.after_value->>'orderId'=$2 ORDER BY a.id DESC LIMIT 1001`,
      [SHOP_DOMAIN, orderId],
    );
    return {
      order: { ...receipt.order, refunds: receipt.order.reversals },
      ...state,
      salesInclusion: {
        state: receipt.state,
        mode: receipt.mode,
        decision: receipt.decision,
      },
      expectedToken: ongoingReviewToken(order, classification),
      canMapCustomer: customer?.rows[0]?.present === true,
      impacts: receipt.impacts,
      history: history.rows.slice(0, 1000),
      historyHasMore: history.rows.length > 1000,
    };
  });
}

export function saveOngoingOrderReview(
  input: ReturnType<typeof validateOngoingReview>,
  actor: WorkbookReviewActor,
) {
  return transaction(true, async (client) => {
    const revision = await client.query<{ revision: number }>(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
      [SHOP_DOMAIN],
    );
    if (!revision.rows.length)
      throw new ChannelError(
        "New order review is unavailable in this database.",
        503,
      );
    const order = await readOrder(client, input.orderId, true);
    const classification = (await classifyOrders([order.id], client)).get(
      order.id,
    );
    if (ongoingReviewToken(order, classification) !== input.expectedToken)
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    const state = ongoingReviewState(order, classification);
    const before = ongoingReporting(order),
      after = { ...before };
    const next = revision.rows[0].revision + 1;
    if (input.mode === "dismiss") {
      if (!state.eligible)
        throw new ChannelError(
          "This order no longer qualifies for the new order flag. Reload it.",
          409,
        );
      if (state.state === "reviewed")
        throw new ChannelError(
          "This order is already reviewed. Reload it.",
          409,
        );
      const decision: OngoingReviewDecision = {
        version: 1,
        orderId: order.id,
        mode: "dismiss",
        revision: next,
        reason: input.reason,
        actor,
        savedAt: new Date().toISOString(),
        evidenceHash: ongoingReviewHash(order, classification),
      };
      after.ongoingReview = decision;
    } else {
      if (
        !before.ongoingReview ||
        (before.ongoingReview as { mode?: unknown }).mode === "reopen"
      )
        throw new ChannelError(
          "This order is already pending review. Reload it.",
          409,
        );
      // Retain a per-order version so reopening cannot restore an old token.
      after.ongoingReview = {
        version: 1,
        orderId: order.id,
        mode: "reopen",
        revision: next,
        reason: input.reason,
        actor,
        savedAt: new Date().toISOString(),
        evidenceHash: ongoingReviewHash(order, classification),
      };
    }
    await client.query(
      "UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE brand_id=$2 AND shop_domain=$3 AND order_id=$4",
      [JSON.stringify(after), BRAND, SHOP_DOMAIN, order.id],
    );
    await client.query(
      "UPDATE app_shopify_channels.revisions SET revision=$1 WHERE shop_domain=$2",
      [next, SHOP_DOMAIN],
    );
    await client.query(
      "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,before_value,after_value) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)",
      [
        SHOP_DOMAIN,
        next,
        actor.id,
        "ongoing_review",
        input.reason,
        JSON.stringify({ orderId: order.id, reporting: before }),
        JSON.stringify({
          orderId: order.id,
          mode: input.mode,
          actor,
          reporting: after,
        }),
      ],
    );
    return {
      saved: true,
      orderId: order.id,
      state: input.mode === "dismiss" ? "reviewed" : "pending",
    };
  });
}
