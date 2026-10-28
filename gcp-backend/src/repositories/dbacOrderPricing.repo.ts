import { pool } from "../config/db";
import { readSnapshot } from "./dbacSales.repo";
import { classifyOrders, ChannelError } from "./shopifyChannels.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import {
  buildOrderPricingReview,
  buildOrderPricingList,
  defaultPricingOrder,
  orderPricingToken,
} from "../services/dbacSales/orderPricing";
import {
  invoiceFinancialHash,
  invoicePolicy,
  canResolveMerchandise,
  type OrderPricingDecision,
  type OrderPricingMode,
} from "../services/dbacSales/invoiceValues";
import { salesOrderIncluded } from "../services/dbacSales/salesInclusion";
import type { OrderRow, ItemRow } from "../services/dbacSales/summary";
import type { DbacFilters } from "../services/dbacSales/types";
import { BUSINESS_CHANNELS } from "../services/dbacSales/filters";
import { capReportingFilters } from "../services/dbacSales/reportingCutoff";
import { readOrderPricingAudit } from "./dbacOrderPricingAudit.repo";

export function validateOrderPricing(body: unknown) {
  const b = body as Record<string, unknown> | null;
  if (
    !b ||
    typeof b.orderId !== "string" ||
    !/^\d+$/.test(b.orderId) ||
    typeof b.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(b.expectedToken)
  )
    throw new ChannelError("Reload the order before saving.");
  if (
    !["default", "keep_discount", "restore_discount", "manual_amount"].includes(
      String(b.mode),
    )
  )
    throw new ChannelError("Choose a pricing option.");
  const mode = b.mode as OrderPricingMode;
  if (
    mode === "manual_amount" &&
    (typeof b.amount !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(b.amount))
  )
    throw new ChannelError(
      "Enter a merchandise amount of zero or more, with at most two decimal places.",
    );
  if (
    mode !== "default" &&
    (typeof b.source !== "string" ||
      b.source.trim().length < 3 ||
      b.source.trim().length > 500)
  )
    throw new ChannelError("Add a short reason or source (3–500 characters).");
  return {
    orderId: b.orderId,
    expectedToken: b.expectedToken,
    mode,
    amount: mode === "manual_amount" ? Number(b.amount).toFixed(2) : undefined,
    source:
      mode === "default"
        ? "Reset to automatic pricing rule"
        : String(b.source).trim(),
  };
}

export async function getOrderPricing(filters: DbacFilters) {
  const selected = pricingFilters(filters);
  const snapshot = await readSnapshot(selected, true, true);
  if (
    !snapshot.classifications ||
    !snapshot.invoiceReportingAvailable ||
    !snapshot.financialAccounting
  )
    throw new ChannelError(
      "Order pricing is unavailable in this database.",
      503,
    );
  return buildOrderPricingReview(snapshot, snapshot.classifications, selected);
}

function pricingFilters(filters: DbacFilters) {
  return {
    ...capReportingFilters(filters),
    dateBasis: "sales" as const,
    businessChannel: "all" as const,
    workbookHistory: true,
    invoiceValues: false,
  };
}

export function validatePricingListOptions(query: Record<string, unknown>) {
  if (query.prefetch === undefined) return undefined;
  if (query.prefetch !== "true")
    throw new ChannelError("Choose a valid pricing view.");
  const scope = query.reviewScope ?? "all",
    channel = query.reviewChannel ?? "all";
  if (scope !== "all" && scope !== "missing" && scope !== "reversed")
    throw new ChannelError("Choose a valid pricing view.");
  if (
    channel !== "all" &&
    !BUSINESS_CHANNELS.some((value) => value === channel)
  )
    throw new ChannelError("Choose a valid pricing channel.");
  return {
    scope,
    channel,
    orderId:
      query.focusOrderId === undefined
        ? undefined
        : validatePricingOrderId(query.focusOrderId),
  };
}

export async function getOrderPricingList(
  filters: DbacFilters,
  initial?: ReturnType<typeof validatePricingListOptions>,
) {
  const selected = pricingFilters(filters);
  const snapshot = await readSnapshot(selected, true, true, {
    includeItems: false,
  });
  if (
    !snapshot.classifications ||
    !snapshot.invoiceReportingAvailable ||
    !snapshot.financialAccounting
  )
    throw new ChannelError(
      "Order pricing is unavailable in this database.",
      503,
    );
  const list = buildOrderPricingList(
    snapshot,
    snapshot.classifications,
    selected,
  );
  if (!initial) return list;
  const choices = list.orders.filter(
    (row) =>
      (initial.scope === "all" ||
        (initial.scope === "missing"
          ? row.missingPrice
          : row.invoiceAdjustmentReversed != null &&
            row.invoiceAdjustmentReversed > 0)) &&
      (initial.channel === "all" || row.channel === initial.channel),
  );
  const first = choices.find((row) => row.id === initial.orderId) ?? choices[0];
  if (!first) return list;
  // Labels alone use this small second read; amounts and token come from the
  // same fresh financial snapshot as the period totals.
  const items = await pool.query<ItemRow>(
    `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 ORDER BY line_item_id`,
    [BRAND, SHOP_DOMAIN, first.id],
  );
  const initialOrder = buildOrderPricingReview(
    {
      ...snapshot,
      orders: snapshot.orders.filter((order) => order.id === first.id),
      items: items.rows,
    },
    snapshot.classifications,
    selected,
  ).orders[0];
  return {
    ...list,
    initialOrder: {
      ...initialOrder,
      ...(await readOrderPricingAudit(
        snapshot.orders.find((order) => order.id === first.id)!,
      )),
    },
  };
}

export function validatePricingOrderId(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,25}$/.test(value))
    throw new ChannelError("Choose a valid order.");
  return value;
}

export async function getOrderPricingOrder(
  filters: DbacFilters,
  orderId: string,
) {
  const selected = pricingFilters(filters);
  const snapshot = await readSnapshot(selected, true, true, { orderId });
  if (
    !snapshot.classifications ||
    !snapshot.invoiceReportingAvailable ||
    !snapshot.financialAccounting
  )
    throw new ChannelError(
      "Order pricing is unavailable in this database.",
      503,
    );
  const order = buildOrderPricingReview(
    snapshot,
    snapshot.classifications,
    selected,
  ).orders.find((row) => row.id === orderId);
  if (!order)
    throw new ChannelError(
      "This order is no longer available for pricing review. Reload the list.",
      404,
    );
  return {
    filters: selected,
    order: {
      ...order,
      ...(await readOrderPricingAudit(
        snapshot.orders.find((original) => original.id === orderId)!,
      )),
    },
  };
}

export async function saveOrderPricing(
  input: ReturnType<typeof validateOrderPricing>,
  actor: string,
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
        "Order pricing is unavailable in this database.",
        503,
      );
    const rows = await client.query<OrderRow>(
      `SELECT order_id AS id,order_name AS name,order_date::text AS date,currency,is_test,cancelled_at::text,financial_status AS payment_status,fulfillment_status,updated_at::text,
      financial_history,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,invoice_reporting
      FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3 FOR UPDATE`,
      [BRAND, SHOP_DOMAIN, input.orderId],
    );
    const order = rows.rows[0];
    if (!order || order.is_test)
      throw new ChannelError("Order not found.", 404);
    const classification = (await classifyOrders([order.id], client)).get(
      order.id,
    );
    if (orderPricingToken(order, classification) !== input.expectedToken)
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    if (!salesOrderIncluded(order, classification, { workbookHistory: true }))
      throw new ChannelError(
        "This order is excluded from sales. Include it before changing pricing.",
        409,
      );
    const history = financialHistory(order),
      base = invoicePolicy(
        defaultPricingOrder(order),
        history.events,
        classification?.channel === "fh_roasted",
      );
    if (!history.complete)
      throw new ChannelError(
        "Complete financial history is required before changing pricing.",
        409,
      );
    const hasSaved =
      !!(
        order.invoice_reporting as {
          pricingDecision?: unknown;
          merchandiseResolution?: unknown;
        } | null
      )?.pricingDecision ||
      !!(order.invoice_reporting as { merchandiseResolution?: unknown } | null)
        ?.merchandiseResolution;
    if (
      !hasSaved &&
      !base.needsMerchandise &&
      !history.events.some((e) => e.lineType === "PRODUCT" && e.discount !== 0)
    )
      throw new ChannelError(
        "This order has no merchandise discount or missing price to review.",
        409,
      );
    if (
      input.mode === "manual_amount" &&
      (!base.needsMerchandise || !canResolveMerchandise(history.events))
    )
      throw new ChannelError(
        "A manual amount is only available for missing original prices without later merchandise edits or returns.",
        409,
      );
    if (
      base.needsMerchandise &&
      !["default", "manual_amount"].includes(input.mode)
    )
      throw new ChannelError(
        "This order has no original price to restore. Enter a confirmed merchandise amount.",
        409,
      );
    const before = order.invoice_reporting ?? null;
    const after = defaultPricingOrder(order).invoice_reporting as Record<
      string,
      unknown
    >;
    if (input.mode !== "default") {
      const decision: OrderPricingDecision = {
        version: 1,
        orderId: order.id,
        currency: order.currency!,
        mode: input.mode,
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
        source: input.source,
        actor,
        savedAt: new Date().toISOString(),
        financialHash: invoiceFinancialHash(order),
      };
      after.pricingDecision = decision;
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
        actor,
        "order_pricing",
        input.source,
        JSON.stringify({ orderId: order.id, reporting: before }),
        JSON.stringify({ orderId: order.id, reporting: after }),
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
