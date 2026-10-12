import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import { classify } from "../services/shopifyChannels/classifier";
import type { ItemRow, OrderRow } from "../services/dbacSales/summary";
import { buildCustomerOrderReview } from "../services/dbacSales/customerOrderReview";
import { readDbacFiscalPeriods } from "./dbacFiscalPeriods.repo";
import {
  ChannelError,
  loadChannelState,
  loadEvidence,
} from "./shopifyChannels.repo";

export function customerId(value: unknown): string {
  if (typeof value !== "string")
    throw new ChannelError("Enter a Shopify customer ID.");
  const id = value.trim().replace(/^gid:\/\/shopify\/Customer\//, "");
  if (!/^\d{1,25}$/.test(id))
    throw new ChannelError("Enter a valid Shopify customer ID.");
  return `gid://shopify/Customer/${id}`;
}

export function customerPage(query: Record<string, unknown>) {
  const integer = (value: unknown, fallback: number, max: number) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value))
      throw new ChannelError("Choose a valid page.");
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > max)
      throw new ChannelError("Choose a valid page.");
    return number;
  };
  return {
    page: integer(query.page, 1, 10000),
    pageSize: integer(query.pageSize, 20, 50),
  };
}

export function customerSearch(value: unknown) {
  if (value !== undefined && typeof value !== "string")
    throw new ChannelError("Enter a customer ID, name or email.");
  const q = (value as string | undefined)?.trim() ?? "";
  if (q.length > 200)
    throw new ChannelError("Keep the search under 200 characters.");
  if (!q) return { kind: "empty" as const, value: null };
  if (/^#\d{1,25}$/.test(q)) return { kind: "order" as const, value: q };
  if (/^\d+$/.test(q) || q.startsWith("gid:"))
    return { kind: "id" as const, value: customerId(q) };
  if (q.length < 2) throw new ChannelError("Enter at least two characters.");
  return { kind: "text" as const, value: `%${q.replace(/[\\%_]/g, "\\$&")}%` };
}

export function customerAccountId(value: unknown): string | null {
  if (value === undefined) return null;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 100 ||
    [...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    throw new ChannelError("Choose a valid company.");
  // Application company IDs are text (normally UUIDs), not Shopify company IDs.
  return value.trim();
}

async function read<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout='25s'");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (
      ["42P01", "3F000", "42501"].includes(
        (error as { code?: string }).code ?? "",
      )
    ) {
      throw new ChannelError(
        "Customer mapping is not installed or accessible in this database.",
        503,
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

const customerFrom = `FROM shopify_identity.customers c
  LEFT JOIN app_shopify_channels.customer_links l ON l.shop_domain=c.shop_domain AND l.customer_id=c.entity_id
  LEFT JOIN app_shopify_channels.accounts a ON a.shop_domain=l.shop_domain AND a.id=l.account_id`;
const customerColumns = `c.entity_id AS id,
  coalesce(nullif(c.payload->>'displayName',''),nullif(trim(concat_ws(' ',c.payload->>'firstName',c.payload->>'lastName')),''),c.entity_id) AS name,
  coalesce(nullif(c.payload->'defaultEmailAddress'->>'emailAddress',''),nullif(c.payload->>'email','')) AS email,
  nullif(c.payload->'defaultAddress'->>'company','') AS company,
  l.account_id AS "accountId",a.name AS "accountName",coalesce(l.channel,a.channel) AS channel,
  coalesce(l.require_review,false) OR coalesce(a.require_review,false) AS "requireReview",
  CASE WHEN l.customer_id IS NULL THEN NULL ELSE jsonb_build_object('accountId',l.account_id,'channel',l.channel,'requireReview',l.require_review) END AS mapping`;
const orderStats = `LEFT JOIN LATERAL (
  SELECT count(*)::integer AS "orderCount",max(o.order_date)::text AS "lastOrderDate"
  FROM shopify_identity.order_contacts i JOIN serving.shopify_orders o
    ON o.shop_domain=i.shop_domain AND o.order_id=split_part(i.entity_id,'/',5) AND o.brand_id=$2
  WHERE i.shop_domain=c.shop_domain AND i.customer_id=c.entity_id AND o.is_test IS NOT TRUE
) stats ON true`;
// Listing sorts by each customer's latest order before applying LIMIT. Aggregate
// the captured orders once instead of repeating that join for every profile.
const customerListStats = `WITH customer_order_stats AS MATERIALIZED (
  SELECT i.shop_domain,i.customer_id,count(*)::integer AS "orderCount",
    max(o.order_date)::text AS "lastOrderDate"
  FROM shopify_identity.order_contacts i JOIN serving.shopify_orders o
    ON o.shop_domain=i.shop_domain AND o.order_id=split_part(i.entity_id,'/',5)
  WHERE i.shop_domain=$1 AND o.brand_id=$2 AND o.is_test IS NOT TRUE
  GROUP BY i.shop_domain,i.customer_id
)`;
const customerOrderFrom = `FROM shopify_identity.order_contacts i JOIN serving.shopify_orders o
  ON o.shop_domain=i.shop_domain AND o.order_id=split_part(i.entity_id,'/',5)
  WHERE i.shop_domain=$1 AND i.customer_id=$3 AND o.brand_id=$2 AND o.is_test IS NOT TRUE`;

export function getCustomers(
  q: unknown,
  pagination: { page: number; pageSize: number },
  filter: unknown = "unmapped",
  accountId?: unknown,
) {
  if (!["unmapped", "mapped", "all"].includes(filter as string))
    throw new ChannelError("Choose a valid customer filter.");
  const search = customerSearch(q);
  const account = customerAccountId(accountId);
  // A linked customer can outlive its captured profile. Keep every company link
  // visible, using the Shopify customer ID when no profile is available.
  const identity = account
    ? "coalesce(c.entity_id,l.customer_id)"
    : "c.entity_id";
  const shop = account ? "l.shop_domain" : "c.shop_domain";
  const from = account
    ? `FROM app_shopify_channels.customer_links l
      JOIN app_shopify_channels.accounts a ON a.shop_domain=l.shop_domain AND a.id=l.account_id
      LEFT JOIN shopify_identity.customers c ON c.shop_domain=l.shop_domain AND c.entity_id=l.customer_id`
    : customerFrom;
  const columns = account
    ? customerColumns.replaceAll("c.entity_id", identity)
    : customerColumns;
  const aggregateStats =
    !account && search.kind === "empty" && filter !== "mapped";
  const stats = aggregateStats
    ? `LEFT JOIN customer_order_stats stats ON stats.shop_domain=${shop} AND stats.customer_id=${identity}`
    : orderStats
        .replaceAll("c.shop_domain", shop)
        .replaceAll("c.entity_id", identity);
  const orderMatch = `EXISTS (SELECT 1 FROM shopify_identity.order_contacts i
    JOIN serving.shopify_orders o ON o.shop_domain=i.shop_domain AND o.order_id=split_part(i.entity_id,'/',5)
    WHERE i.shop_domain=${shop} AND i.customer_id=${identity} AND o.brand_id=$2
    AND o.is_test IS NOT TRUE AND o.order_name=$4)`;
  const condition =
    search.kind === "empty"
      ? filter === "all"
        ? "TRUE"
        : filter === "mapped"
          ? "l.customer_id IS NOT NULL"
          : "l.customer_id IS NULL"
      : search.kind === "order"
        ? `($3::text IS NOT NULL AND ${orderMatch})`
        : search.kind === "id"
          ? `(${identity}=$3 OR ${orderMatch})`
          : `(concat_ws(' ',c.payload->>'displayName',c.payload->>'firstName',c.payload->>'lastName',c.payload->>'email',c.payload->'defaultEmailAddress'->>'emailAddress',a.name) ILIKE $3)`;
  return read(async (client) => {
    // Count and rows share one snapshot; company links never duplicate a customer.
    const params =
      search.kind === "empty"
        ? [SHOP_DOMAIN, BRAND]
        : search.kind === "id" || search.kind === "order"
          ? [
              SHOP_DOMAIN,
              BRAND,
              search.value,
              search.kind === "order"
                ? search.value
                : `#${String(search.value).split("/").at(-1)}`,
            ]
          : [SHOP_DOMAIN, BRAND, search.value];
    if (account) params.push(account);
    const where = `WHERE ${shop}=$1 AND $2::text IS NOT NULL AND (${condition})${account ? ` AND l.account_id=$${params.length}` : ""}`;
    const count = await client.query<{ total: number }>(
      `SELECT count(*)::integer AS total ${from} ${where}`,
      params,
    );
    const offset = (pagination.page - 1) * pagination.pageSize;
    const result = await client.query(
      `${aggregateStats ? `${customerListStats}\n` : ""}SELECT ${columns},coalesce(stats."orderCount",0)::integer AS "orderCount",stats."lastOrderDate" ${from} ${stats} ${where}
      ORDER BY stats."lastOrderDate"::date DESC NULLS LAST,lower(coalesce(c.payload->>'displayName',${identity})),${identity} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pagination.pageSize, offset],
    );
    const total = count.rows[0].total;
    return {
      customers: result.rows,
      total,
      ...pagination,
      hasMore: offset + result.rows.length < total,
    };
  });
}

export function getCustomerOrders(
  id: string,
  pagination: { page: number; pageSize: number },
) {
  return read(async (client) => {
    const params = [SHOP_DOMAIN, BRAND, id];
    const customer = await client.query(
      `SELECT ${customerColumns},stats.* ${customerFrom} ${orderStats} WHERE c.shop_domain=$1 AND c.entity_id=$3`,
      params,
    );
    if (!customer.rows.length)
      throw new ChannelError("Captured customer not found.", 404);
    // Read captured orders directly, including saved exclusions, so admins can undo them.
    const total = Number(customer.rows[0].orderCount);
    const offset = (pagination.page - 1) * pagination.pageSize;
    const orders = await client.query<OrderRow>(
      `SELECT o.order_id AS id,o.order_name AS name,o.order_date::text AS date,o.currency,o.is_test,o.cancelled_at::text,
      o.financial_status AS payment_status,o.fulfillment_status,o.updated_at::text,o.financial_history,o.financial_history_version,
      o.financial_order_updated_at::text,o.financial_captured_at::text,o.invoice_reporting,
      o.financial_first_event_date::text,o.financial_last_event_date::text
      ${customerOrderFrom} ORDER BY o.order_date DESC,o.order_id DESC LIMIT $4 OFFSET $5`,
      [...params, pagination.pageSize, offset],
    );
    const ids = orders.rows.map((o) => o.id);
    const state = await loadChannelState(client);
    const evidence = await loadEvidence(client, ids);
    const classifications = new Map(
      evidence.map((e) => [e.orderId, classify(e, state)]),
    );
    const items = ids.length
      ? await client.query<ItemRow>(
          `SELECT order_id,line_item_id AS line_id,title,variant_title FROM serving.shopify_order_items WHERE brand_id=$1 AND shop_domain=$2 AND order_id=ANY($3::text[]) ORDER BY order_id,line_item_id`,
          [BRAND, SHOP_DOMAIN, ids],
        )
      : { rows: [] as ItemRow[] };
    const calendar = await readDbacFiscalPeriods(client);
    const rows = orders.rows.map((order) => {
      const result = buildCustomerOrderReview(
        order,
        items.rows.filter((i) => i.order_id === order.id),
        classifications.get(order.id),
        calendar,
      );
      return customerOrderListRow(result);
    });
    return {
      customer: customer.rows[0],
      orders: rows,
      total,
      ...pagination,
      hasMore: offset + rows.length < total,
    };
  });
}

// The detail and list share the same financial calculator and inclusion policy.
function customerOrderListRow(
  result: ReturnType<typeof buildCustomerOrderReview>,
) {
  const decision = result.effectiveDecision ?? result.decision;
  return {
    id: result.order.id,
    number: result.order.number,
    date: result.order.date,
    channel: result.order.channel,
    currency: result.order.currency,
    recordedSales: result.order.recordedSales,
    countedSales: result.order.currentSales,
    state: result.state,
    reviewSource:
      result.reviewSource === "manual"
        ? "order"
        : result.reviewSource === "automatic"
          ? "default"
          : "workbook",
    reason: decision?.reason ?? null,
    actor: decision?.actor ?? null,
    savedAt: decision?.savedAt ?? null,
    shopifyUrl: result.order.shopifyUrl,
  };
}
