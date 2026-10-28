import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { ChannelError, classifyOrders } from "./shopifyChannels.repo";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import {
  buildOrderShipping,
  buildOrderShippingPreview,
  projectShippingOrder,
} from "../services/dbacSales/orderShipping";
import type { OrderRow, ItemRow } from "../services/dbacSales/summary";
import type { WorkbookReviewActor } from "../services/dbacSales/workbookExclusions";

export function validateShippingOrderId(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,25}$/.test(value))
    throw new ChannelError("Choose a valid order.");
  return value;
}
export function validateOrderShipping(body: unknown, saving = false) {
  const value = body as Record<string, unknown> | null;
  const orderId = validateShippingOrderId(value?.orderId);
  if (
    typeof value?.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedToken)
  )
    throw new ChannelError("Reload the order before previewing shipping.");
  if (value.mode !== "manual" && value.mode !== "default")
    throw new ChannelError(
      "Choose a shipping charge or restore Shopify shipping.",
    );
  if (
    value.mode === "manual" &&
    (typeof value.amount !== "string" || !/^\d{1,8}\.\d{2}$/.test(value.amount))
  )
    throw new ChannelError("Enter a shipping charge from 0.00 to 99999999.99.");
  if (
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.trim().length > 500
  )
    throw new ChannelError("Add a reason (3–500 characters).");
  if (
    value.source !== undefined &&
    value.source !== null &&
    (typeof value.source !== "string" || value.source.length > 250)
  )
    throw new ChannelError("Keep the shipping reference under 250 characters.");
  if (
    saving &&
    (typeof value.previewToken !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.previewToken))
  )
    throw new ChannelError("Preview shipping changes before saving.");
  return {
    orderId,
    expectedToken: value.expectedToken,
    mode: value.mode as "manual" | "default",
    ...(value.mode === "manual" ? { amount: value.amount as string } : {}),
    reason: value.reason.trim(),
    source:
      typeof value.source === "string" ? value.source.trim() || null : null,
    ...(saving ? { previewToken: value.previewToken as string } : {}),
  };
}
async function transaction<T>(
  write: boolean,
  fn: (client: PoolClient) => Promise<T>,
) {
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
    throw error;
  } finally {
    client.release();
  }
}
async function context(client: PoolClient, orderId: string, lock = false) {
  const orders = await client.query<OrderRow>(
    `SELECT order_id AS id,order_name AS name,order_date::text AS date,currency,is_test,cancelled_at::text,financial_status AS payment_status,fulfillment_status,
    updated_at::text,financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,invoice_reporting,
    financial_first_event_date::text,financial_last_event_date::text FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3${lock ? " FOR UPDATE" : ""}`,
    [BRAND, SHOP_DOMAIN, orderId],
  );
  const order = orders.rows[0];
  if (!order || order.is_test) throw new ChannelError("Order not found.", 404);
  const classification = (await classifyOrders([orderId], client)).get(orderId);
  if (!classification)
    throw new ChannelError(
      "Order classification is unavailable. Reload the order.",
      409,
    );
  const items = await client.query<ItemRow>(
    `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 ORDER BY line_item_id`,
    [BRAND, SHOP_DOMAIN, orderId],
  );
  const calendar = await readDbacFiscalPeriods(client);
  const dates = [
    order.date,
    ...financialHistory(order).events.map((event) => event.date),
    order.financial_first_event_date,
    order.financial_last_event_date,
  ].filter((date): date is string => !!date);
  if (
    dates.some(
      (date) =>
        !calendar.some((period) => date >= period.start && date <= period.end),
    )
  )
    throw new ChannelError(
      "The fiscal calendar is missing an order's financial period.",
      503,
    );
  return { order, items: items.rows, classification, calendar };
}
export function getOrderShipping(orderId: string) {
  return transaction(false, async (client) => {
    const { order, items, classification, calendar } = await context(
      client,
      orderId,
    );
    const history = await client.query(
      `SELECT a.id::text,a.after_value->>'mode' AS mode,a.after_value->>'amount' AS amount,a.reason,a.after_value->>'source' AS source,a.after_value->'actor' AS actor,a.created_at::text AS "savedAt" FROM app_shopify_channels.audit a WHERE a.shop_domain=$1 AND a.action='order_shipping' AND a.after_value->>'orderId'=$2 ORDER BY a.id DESC LIMIT 1001`,
      [SHOP_DOMAIN, orderId],
    );
    return {
      ...buildOrderShipping(order, items, classification, calendar),
      history: history.rows.slice(0, 1000),
      historyHasMore: history.rows.length > 1000,
    };
  });
}
export function previewOrderShipping(
  input: ReturnType<typeof validateOrderShipping>,
) {
  return transaction(false, async (client) => {
    const { order, items, classification, calendar } = await context(
      client,
      input.orderId,
    );
    const preview = buildOrderShippingPreview(
      order,
      items,
      classification,
      calendar,
      input,
    );
    if (preview.expectedToken !== input.expectedToken)
      throw new ChannelError(
        "This order changed. Reload it before previewing shipping.",
        409,
      );
    if (!financialHistory(order).complete || !order.currency)
      throw new ChannelError(
        "Complete financial history is required before changing shipping.",
        409,
      );
    return preview;
  });
}
export function saveOrderShipping(
  input: ReturnType<typeof validateOrderShipping>,
  actor: WorkbookReviewActor,
) {
  return transaction(true, async (client) => {
    const locked = await client.query<{ revision: number }>(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
      [SHOP_DOMAIN],
    );
    if (!locked.rows.length)
      throw new ChannelError("Order shipping review is unavailable.", 503);
    const { order, items, classification, calendar } = await context(
      client,
      input.orderId,
      true,
    );
    const preview = buildOrderShippingPreview(
      order,
      items,
      classification,
      calendar,
      input,
    );
    if (
      preview.expectedToken !== input.expectedToken ||
      preview.previewToken !== input.previewToken
    )
      throw new ChannelError(
        "This order or preview changed. Reload shipping before saving.",
        409,
      );
    if (!financialHistory(order).complete || !order.currency)
      throw new ChannelError(
        "Complete financial history is required before changing shipping.",
        409,
      );
    const after = projectShippingOrder(
      order,
      input,
      actor,
      new Date().toISOString(),
    );
    await client.query(
      "UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE brand_id=$2 AND shop_domain=$3 AND order_id=$4",
      [JSON.stringify(after.invoice_reporting), BRAND, SHOP_DOMAIN, order.id],
    );
    const revision = locked.rows[0].revision + 1;
    await client.query(
      "UPDATE app_shopify_channels.revisions SET revision=$1 WHERE shop_domain=$2",
      [revision, SHOP_DOMAIN],
    );
    await client.query(
      "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,before_value,after_value) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)",
      [
        SHOP_DOMAIN,
        revision,
        actor.id,
        "order_shipping",
        input.reason,
        JSON.stringify({
          orderId: order.id,
          customerId: classification.customerId,
          shippingDecision:
            (order.invoice_reporting as Record<string, unknown> | null)
              ?.shippingDecision ?? null,
        }),
        JSON.stringify({
          orderId: order.id,
          customerId: classification.customerId,
          mode: input.mode,
          amount: input.mode === "manual" ? input.amount : null,
          source: input.source,
          actor,
          shippingDecision:
            (after.invoice_reporting as Record<string, unknown> | null)
              ?.shippingDecision ?? null,
        }),
      ],
    );
    return { saved: true, orderId: order.id, mode: input.mode, revision };
  });
}
