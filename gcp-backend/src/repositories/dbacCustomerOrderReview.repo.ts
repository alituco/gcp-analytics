import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { classifyOrders, ChannelError } from "./shopifyChannels.repo";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { buildCustomerOrderReview } from "../services/dbacSales/customerOrderReview";
import { financialHistory } from "../services/dbacSales/financialHistory";
import { salesInclusionToken } from "../services/dbacSales/salesInclusion";
import type { SalesInclusionDecision } from "../services/dbacSales/salesInclusionDecision";
import type { WorkbookReviewActor } from "../services/dbacSales/workbookExclusions";
import type { OrderRow, ItemRow } from "../services/dbacSales/summary";

export function validateCustomerOrderId(value: unknown): string {
  if (typeof value !== "string" || !/^\d+$/.test(value))
    throw new ChannelError("Choose a valid order.");
  return value;
}
export function validateCustomerOrderReview(body: unknown) {
  const b = body as Record<string, unknown> | null;
  const orderId = validateCustomerOrderId(b?.orderId);
  if (
    typeof b?.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(b.expectedToken)
  )
    throw new ChannelError("Reload the order before saving.");
  if (b.mode !== "include" && b.mode !== "exclude" && b.mode !== "default")
    throw new ChannelError("Choose include, exclude or default.");
  if (
    typeof b.reason !== "string" ||
    b.reason.trim().length < 3 ||
    b.reason.trim().length > 500
  )
    throw new ChannelError("Add a reason (3–500 characters).");
  return {
    orderId,
    expectedToken: b.expectedToken,
    mode: b.mode as "include" | "exclude" | "default",
    reason: b.reason.trim(),
  };
}
async function readOrder(client: PoolClient, id: string, lock = false) {
  const { rows } = await client.query<OrderRow>(
    `SELECT order_id AS id,order_name AS name,order_date::text AS date,currency,is_test,cancelled_at::text,financial_status AS payment_status,fulfillment_status,
    updated_at::text,financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,invoice_reporting,
    financial_first_event_date::text,financial_last_event_date::text
    FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3${lock ? " FOR UPDATE" : ""}`,
    [BRAND, SHOP_DOMAIN, id],
  );
  const order = rows[0];
  if (!order || order.is_test) throw new ChannelError("Order not found.", 404);
  return order;
}
export async function getCustomerOrderReview(orderId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout='15s'");
    const order = await readOrder(client, orderId),
      classification = (await classifyOrders([orderId], client)).get(orderId);
    const items = await client.query<ItemRow>(
      `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 ORDER BY line_item_id`,
      [BRAND, SHOP_DOMAIN, orderId],
    );
    const calendar = await readDbacFiscalPeriods(client);
    const history = await client.query<{
      id: string;
      mode: string;
      reason: string;
      actor: WorkbookReviewActor;
      savedAt: string;
    }>(
      `SELECT id::text,CASE WHEN after_value->>'mode'='reopen' THEN 'default' ELSE after_value->>'mode' END AS mode,reason,after_value->'actor' AS actor,created_at::text AS "savedAt"
      FROM app_shopify_channels.audit WHERE shop_domain=$1 AND action IN ('sales_inclusion','workbook_review') AND after_value->>'orderId'=$2 ORDER BY id DESC LIMIT 1001`,
      [SHOP_DOMAIN, orderId],
    );
    const result = {
      ...buildCustomerOrderReview(order, items.rows, classification, calendar),
      history: history.rows.slice(0, 1000),
      historyHasMore: history.rows.length > 1000,
    };
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
export async function saveCustomerOrderReview(
  input: ReturnType<typeof validateCustomerOrderReview>,
  actor: WorkbookReviewActor,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL statement_timeout='15s'");
    const revision = await client.query<{ revision: number }>(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
      [SHOP_DOMAIN],
    );
    if (!revision.rows.length)
      throw new ChannelError(
        "Order review is unavailable in this database.",
        503,
      );
    const order = await readOrder(client, input.orderId, true),
      classification = (await classifyOrders([order.id], client)).get(order.id);
    if (salesInclusionToken(order, classification) !== input.expectedToken)
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    if (
      input.mode === "include" &&
      (!financialHistory(order).complete || !order.currency)
    )
      throw new ChannelError(
        "Complete financial history is required before including this order.",
        409,
      );
    const before = order.invoice_reporting ?? null,
      after = { ...((before as Record<string, unknown> | null) ?? {}) };
    if (input.mode === "default") {
      if (!after.salesInclusion)
        throw new ChannelError(
          "This order already uses its default. Reload the page.",
          409,
        );
      delete after.salesInclusion;
    } else {
      const review: SalesInclusionDecision = {
        version: 1,
        brand: BRAND,
        shopDomain: SHOP_DOMAIN,
        orderId: order.id,
        mode: input.mode,
        reason: input.reason,
        actor,
        savedAt: new Date().toISOString(),
      };
      after.salesInclusion = review;
    }
    await client.query(
      "UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE brand_id=$2 AND shop_domain=$3 AND order_id=$4",
      [JSON.stringify(after), BRAND, SHOP_DOMAIN, order.id],
    );
    const next = revision.rows[0].revision + 1;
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
        "sales_inclusion",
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
    await client.query("COMMIT");
    return { orderId: order.id, mode: input.mode, saved: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((error as { code?: string }).code === "40001")
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    throw error;
  } finally {
    client.release();
  }
}
