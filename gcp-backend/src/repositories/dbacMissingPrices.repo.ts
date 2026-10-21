import { createHash } from "node:crypto";
import { pool } from "../config/db";
import { readSnapshot } from "./dbacSales.repo";
import { capReportingFilters } from "../services/dbacSales/reportingCutoff";
import { classifyOrders, ChannelError } from "./shopifyChannels.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import {
  summarizeChannelOrders,
  type ReportClassification,
} from "../services/dbacSales/channelReporting";
import {
  invoiceFinancialHash,
  invoicePolicy,
  type MerchandiseResolution,
} from "../services/dbacSales/invoiceValues";
import type { OrderRow } from "../services/dbacSales/summary";
import type { DbacFilters } from "../services/dbacSales/types";
import { salesOrderIncluded } from "../services/dbacSales/salesInclusion";
import { reportingEvidence } from "../services/dbacSales/reportingEvidence";

export function priceReviewToken(
  order: OrderRow,
  classification?: ReportClassification,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        financial: invoiceFinancialHash(order),
        reporting: reportingEvidence(order),
        channel: classification?.channel,
        customer: classification?.customerId,
      }),
    )
    .digest("hex");
}
export function validatePriceResolution(body: unknown) {
  const b = body as Record<string, unknown> | null;
  if (
    !b ||
    typeof b.orderId !== "string" ||
    !/^\d+$/.test(b.orderId) ||
    typeof b.expectedToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(b.expectedToken)
  )
    throw new ChannelError("Reload the missing-price order before saving.");
  if (typeof b.amount !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(b.amount))
    throw new ChannelError(
      "Enter a merchandise total of zero or more, with at most two decimal places.",
    );
  if (
    typeof b.source !== "string" ||
    b.source.trim().length < 3 ||
    b.source.trim().length > 500
  )
    throw new ChannelError(
      "Add a short source, such as an invoice number or Shopify order note (3–500 characters).",
    );
  return {
    orderId: b.orderId,
    expectedToken: b.expectedToken,
    amount: Number(b.amount).toFixed(2),
    source: b.source.trim(),
  };
}
function canResolve(order: OrderRow) {
  const h = financialHistory(order);
  // A net adjustment for later item edits/returns cannot be inferred from the
  // initial missing price. Those cases require fixing source evidence first.
  return (
    h.complete &&
    h.events
      .filter((e) => e.lineType === "PRODUCT")
      .every((e) => e.reason === "ORDER" && e.action === "ORDER")
  );
}
export async function getMissingPrices(filters: DbacFilters) {
  filters = capReportingFilters(filters);
  const snapshot = await readSnapshot(filters, true, true);
  if (!snapshot.classifications || !snapshot.invoiceReportingAvailable)
    throw new ChannelError(
      "Price review is unavailable in this database.",
      503,
    );
  const result = summarizeChannelOrders(
    snapshot,
    { ...filters, dateBasis: "sales", businessChannel: "fh_roasted" },
    snapshot.classifications,
    1,
    100000,
    "",
  );
  const originals = new Map(snapshot.orders.map((o) => [o.id, o]));
  return {
    filters,
    orders: result.orders
      .filter((o) => o.missingInvoiceOrders)
      .map((o) => {
        const order = originals.get(o.id)!;
        const c = snapshot.classifications!.get(
          o.id,
        ) as ReportClassification & { customerName?: string | null };
        return {
          id: o.id,
          number: o.name,
          date: o.date,
          customer: c?.accountName ?? c?.customerName ?? "Unknown customer",
          currency: o.currency,
          shipping: o.shipping,
          expectedToken: priceReviewToken(order, c),
          canResolve: canResolve(order),
          shopifyUrl: `https://admin.shopify.com/store/dunn-brothers-coffee/orders/${o.id}`,
        };
      }),
  };
}
export async function saveMissingPrice(
  input: ReturnType<typeof validatePriceResolution>,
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
        "Price review is unavailable in this database.",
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
    if (
      classification?.channel !== "fh_roasted" ||
      priceReviewToken(order, classification) !== input.expectedToken
    )
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    if (!salesOrderIncluded(order, classification, { workbookHistory: true }))
      throw new ChannelError(
        "This order is excluded from sales. Include it before changing pricing.",
        409,
      );
    const h = financialHistory(order);
    if (
      !canResolve(order) ||
      !invoicePolicy(order, h.events, true).missingMerchandise
    )
      throw new ChannelError(
        "This order no longer needs an original price, or its history needs review. Reload the page.",
        409,
      );
    const resolution: MerchandiseResolution = {
      version: 1,
      orderId: order.id,
      currency: order.currency!,
      amount: input.amount,
      source: input.source,
      actor,
      savedAt: new Date().toISOString(),
      financialHash: invoiceFinancialHash(order),
    };
    const before = order.invoice_reporting ?? null;
    const after = {
      ...((before as object) ?? {}),
      merchandiseResolution: resolution,
    };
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
        "missing_merchandise_price",
        input.source,
        JSON.stringify({ orderId: order.id, reporting: before }),
        JSON.stringify({ orderId: order.id, reporting: after }),
      ],
    );
    await client.query("COMMIT");
    return { orderId: order.id, amount: resolution.amount, saved: true };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((e as { code?: string }).code === "40001")
      throw new ChannelError(
        "This order changed. Reload it before saving.",
        409,
      );
    throw e;
  } finally {
    client.release();
  }
}
