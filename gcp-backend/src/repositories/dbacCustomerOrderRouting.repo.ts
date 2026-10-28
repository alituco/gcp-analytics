import type { PoolClient } from "pg";
import { pool } from "../config/db";
import {
  ChannelError,
  loadChannelState,
  loadEvidence,
} from "./shopifyChannels.repo";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import { salesInclusionState } from "../services/dbacSales/salesInclusion";
import { salesInclusionDecision } from "../services/dbacSales/salesInclusionDecision";
import {
  ongoingReviewCandidate,
  ongoingReviewHash,
  ongoingReviewState,
  ongoingReviewToken,
  ONGOING_REVIEW_START,
} from "../services/dbacSales/ongoingReview";
import { reportingThrough } from "../services/dbacSales/reportingCutoff";
import { classify } from "../services/shopifyChannels/classifier";
import {
  buildCustomerOrderRouting,
  customerOrderRoutingToken,
  projectOrderRouting,
  ORDER_ROUTING_CHANNELS,
  type OrderRoutingChannel,
} from "../services/dbacSales/customerOrderRouting";
import type { WorkbookReviewActor } from "../services/dbacSales/workbookExclusions";
import type { OrderRow, ItemRow } from "../services/dbacSales/summary";

export function validateCustomerOrderRoutingId(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,25}$/.test(value))
    throw new ChannelError("Choose a valid order.");
  return value;
}
export function validateCustomerOrderRouting(body: unknown) {
  const value = body as Record<string, unknown> | null;
  const orderId = validateCustomerOrderRoutingId(value?.orderId);
  if (
    typeof value?.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedToken)
  )
    throw new ChannelError("Reload the order before saving.");
  if (
    value.mode !== "customer" &&
    value.mode !== "channel" &&
    value.mode !== "exclude" &&
    value.mode !== "restore"
  )
    throw new ChannelError("Choose follow customer, a channel or exclude.");
  if (
    (value.mode === "channel" || value.channel !== undefined) &&
    !ORDER_ROUTING_CHANNELS.includes(value.channel as OrderRoutingChannel)
  )
    throw new ChannelError("Choose E-commerce, Wholesale, FH Roasted or CPG.");
  if (
    typeof value.reason !== "string" ||
    value.reason.trim().length < 3 ||
    value.reason.trim().length > 500
  )
    throw new ChannelError("Add a reason (3–500 characters).");
  if (
    (value.reviewExpectedToken !== undefined || value.mode === "restore") &&
    (!["exclude", "restore"].includes(value.mode) ||
      typeof value.reviewExpectedToken !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.reviewExpectedToken))
  )
    throw new ChannelError(
      "Reload the order review before excluding and marking it reviewed.",
    );
  return {
    orderId,
    expectedToken: value.expectedToken,
    mode: value.mode as "customer" | "channel" | "exclude" | "restore",
    ...(value.mode === "channel"
      ? { channel: value.channel as OrderRoutingChannel }
      : {}),
    reason: value.reason.trim(),
    ...(value.reviewExpectedToken !== undefined
      ? { reviewExpectedToken: value.reviewExpectedToken as string }
      : {}),
  };
}

async function readOrder(client: PoolClient, orderId: string, lock = false) {
  const result = await client.query<OrderRow>(
    `SELECT order_id AS id,order_name AS name,order_date::text AS date,currency,is_test,cancelled_at::text,financial_status AS payment_status,fulfillment_status,
    updated_at::text,financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,invoice_reporting,
    financial_first_event_date::text,financial_last_event_date::text
    FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3${lock ? " FOR UPDATE" : ""}`,
    [BRAND, SHOP_DOMAIN, orderId],
  );
  const order = result.rows[0];
  if (!order || order.is_test) throw new ChannelError("Order not found.", 404);
  return order;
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
async function context(client: PoolClient, order: OrderRow) {
  const orderId = order.id;
  const state = await loadChannelState(client);
  const evidence = (await loadEvidence(client, [orderId]))[0];
  if (!evidence)
    throw new ChannelError(
      "Order details are unavailable. Reload the order.",
      409,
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
  return { state, evidence, calendar };
}

export function getCustomerOrderRouting(orderId: string) {
  return transaction(false, async (client) => {
    const order = await readOrder(client, orderId);
    const { state, evidence, calendar } = await context(client, order);
    const items = await client.query<ItemRow>(
      `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 ORDER BY line_item_id`,
      [BRAND, SHOP_DOMAIN, orderId],
    );
    const history = await client.query<{
      id: string;
      mode: string;
      channel: string | null;
      reason: string;
      actor: WorkbookReviewActor;
      savedAt: string;
    }>(
      `SELECT a.id::text,
      CASE WHEN a.action='order' THEN CASE WHEN a.after_value->>'channel' IS NULL THEN 'customer' ELSE 'channel' END
        WHEN a.after_value->>'mode'='reopen' THEN 'default' ELSE coalesce(a.after_value->>'mode',a.action) END AS mode,
      coalesce(a.after_value->'override'->>'channel',a.after_value->>'channel') AS channel,a.reason,
      CASE WHEN jsonb_typeof(a.after_value->'actor')='object' THEN a.after_value->'actor' ELSE
        jsonb_build_object('id',a.actor,'name',coalesce(nullif(btrim(to_jsonb(u)->>'full_name'),''),nullif(btrim(to_jsonb(u)->>'name'),''),nullif(btrim(concat_ws(' ',to_jsonb(u)->>'first_name',to_jsonb(u)->>'last_name')),'')),'email',u.email) END AS actor,
      a.created_at::text AS "savedAt"
      FROM app_shopify_channels.audit a LEFT JOIN public.users u ON u.id::text=a.actor
      WHERE a.shop_domain=$1 AND a.action IN ('customer_order_routing','sales_inclusion','workbook_review','order')
      AND (a.before_value->>'orderId'=$2 OR a.after_value->>'orderId'=$2)
      ORDER BY a.id DESC LIMIT 1001`,
      [SHOP_DOMAIN, orderId],
    );
    return {
      ...buildCustomerOrderRouting(
        order,
        items.rows,
        evidence,
        state,
        calendar,
      ),
      history: history.rows.slice(0, 1000),
      historyHasMore: history.rows.length > 1000,
    };
  });
}

export function saveCustomerOrderRouting(
  input: ReturnType<typeof validateCustomerOrderRouting>,
  actor: WorkbookReviewActor,
) {
  return transaction(true, async (client) => {
    const locked = await client.query<{ revision: number }>(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
      [SHOP_DOMAIN],
    );
    if (!locked.rows.length)
      throw new ChannelError(
        "Order routing is unavailable in this database.",
        503,
      );
    const order = await readOrder(client, input.orderId, true);
    const { state, evidence, calendar } = await context(client, order);
    if (
      customerOrderRoutingToken(order, evidence, state, calendar) !==
      input.expectedToken
    )
      throw new ChannelError(
        "This order or its customer mapping changed. Reload it before saving.",
        409,
      );
    if (input.reviewExpectedToken) {
      const classification = classify(evidence, state);
      if (
        ongoingReviewToken(order, classification) !==
          input.reviewExpectedToken ||
        order.date > reportingThrough() ||
        order.date < ONGOING_REVIEW_START ||
        (input.mode === "restore"
          ? salesInclusionDecision(order)?.mode !== "exclude"
          : !ongoingReviewCandidate(order, classification) ||
            !ongoingReviewState(order, classification).eligible)
      )
        throw new ChannelError(
          "This order review changed. Reload it before changing the exclusion and flag.",
          409,
        );
    }
    const savedAt = new Date().toISOString();
    const revision = locked.rows[0].revision + 1;
    const reviewMode = input.mode === "restore" ? "reopen" : "dismiss";
    const projected = projectOrderRouting(
      order,
      evidence,
      state,
      input,
      actor,
      input.reason,
      savedAt,
    );
    if (input.reviewExpectedToken)
      projected.order.invoice_reporting = {
        ...((projected.order.invoice_reporting as Record<
          string,
          unknown
        > | null) ?? {}),
        ongoingReview: {
          version: 1,
          orderId: order.id,
          mode: reviewMode,
          revision,
          reason: input.reason,
          actor,
          savedAt,
          evidenceHash: ongoingReviewHash(
            projected.order,
            projected.classification,
          ),
        },
      };
    if (
      salesInclusionState(projected.order, projected.classification).state ===
        "included" &&
      (!financialHistory(order).complete || !order.currency)
    )
      throw new ChannelError(
        "Complete financial history is required before including or routing this order.",
        409,
      );
    if (input.mode === "customer")
      await client.query(
        "DELETE FROM app_shopify_channels.order_overrides WHERE shop_domain=$1 AND order_id=$2",
        [SHOP_DOMAIN, order.id],
      );
    else if (input.mode === "channel")
      await client.query(
        `INSERT INTO app_shopify_channels.order_overrides(shop_domain,order_id,account_id,channel) VALUES($1,$2,NULL,$3)
        ON CONFLICT(shop_domain,order_id) DO UPDATE SET account_id=NULL,channel=EXCLUDED.channel,updated_at=now()`,
        [SHOP_DOMAIN, order.id, input.channel],
      );
    await client.query(
      "UPDATE serving.shopify_orders SET invoice_reporting=$1::jsonb WHERE brand_id=$2 AND shop_domain=$3 AND order_id=$4",
      [
        JSON.stringify(projected.order.invoice_reporting),
        BRAND,
        SHOP_DOMAIN,
        order.id,
      ],
    );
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
        "customer_order_routing",
        input.reason,
        JSON.stringify({
          orderId: order.id,
          customerId: evidence.customerId,
          override: state.overrides.get(order.id) ?? null,
          reporting: order.invoice_reporting ?? null,
        }),
        JSON.stringify({
          orderId: order.id,
          customerId: evidence.customerId,
          mode: input.mode,
          channel: projected.override?.channel ?? null,
          actor,
          override: projected.override,
          reporting: projected.order.invoice_reporting,
        }),
      ],
    );
    if (input.reviewExpectedToken)
      await client.query(
        "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,before_value,after_value) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)",
        [
          SHOP_DOMAIN,
          revision,
          actor.id,
          "ongoing_review",
          input.reason,
          JSON.stringify({
            orderId: order.id,
            reporting: order.invoice_reporting ?? null,
          }),
          JSON.stringify({
            orderId: order.id,
            mode: reviewMode,
            salesAction: input.mode === "restore" ? "restore" : "exclude",
            actor,
            reporting: projected.order.invoice_reporting,
          }),
        ],
      );
    return {
      saved: true,
      orderId: order.id,
      mode: input.mode,
      channel: projected.override?.channel ?? null,
      revision,
      ...(input.reviewExpectedToken
        ? { reviewed: input.mode !== "restore" }
        : {}),
    };
  });
}
