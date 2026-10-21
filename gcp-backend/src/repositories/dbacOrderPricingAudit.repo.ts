import { isDeepStrictEqual } from "node:util";
import { pool } from "../config/db";
import { ChannelError } from "./shopifyChannels.repo";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import type { OrderRow } from "../services/dbacSales/summary";
import type { OrderPricingMode } from "../services/dbacSales/invoiceValues";

const HISTORY_LIMIT = 50;
type RecordValue = Record<string, unknown>;
export type PricingAuditActor = {
  id: string;
  name: string | null;
  email: string | null;
};
export type PricingAuditDecision = {
  mode: OrderPricingMode | "unavailable";
  amount?: string;
  currency?: string;
};
export type PricingAuditEntry = {
  id: string;
  actor: PricingAuditActor;
  savedAt: string;
  source: string;
  before: PricingAuditDecision;
  after: PricingAuditDecision;
};

function record(value: unknown): RecordValue | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
}
function pricingEvidence(value: unknown) {
  const reporting = record(value);
  return {
    pricingDecision: reporting?.pricingDecision ?? null,
    merchandiseResolution: reporting?.merchandiseResolution ?? null,
  };
}
function storedDecision(value: unknown): RecordValue | null {
  const evidence = pricingEvidence(value);
  return (
    record(evidence.pricingDecision) ?? record(evidence.merchandiseResolution)
  );
}
function decision(value: unknown): PricingAuditDecision {
  const evidence = pricingEvidence(value);
  const selected = record(evidence.pricingDecision);
  const legacy = record(evidence.merchandiseResolution);
  if (!selected && !legacy)
    return evidence.pricingDecision !== null ||
      evidence.merchandiseResolution !== null
      ? { mode: "unavailable" }
      : { mode: "default" };
  const mode = selected ? selected.mode : "manual_amount";
  if (
    !["keep_discount", "restore_discount", "manual_amount"].includes(
      String(mode),
    )
  )
    return { mode: "unavailable" };
  const entry = selected ?? legacy!;
  if (mode === "manual_amount" && typeof entry.amount !== "string")
    return { mode: "unavailable" };
  return {
    mode: mode as OrderPricingMode,
    ...(mode === "manual_amount" && typeof entry.amount === "string"
      ? { amount: entry.amount }
      : {}),
    ...(typeof entry.currency === "string" ? { currency: entry.currency } : {}),
  };
}
const actorId = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value : "unknown";
const validDate = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/** Read history without mutating pricing or the source Shopify ledger. */
export async function readOrderPricingAudit(order: OrderRow) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout='15s'");
    const current = await client.query<{ invoice_reporting: unknown }>(
      `SELECT invoice_reporting FROM serving.shopify_orders WHERE brand_id=$1 AND shop_domain=$2 AND order_id=$3`,
      [BRAND, SHOP_DOMAIN, order.id],
    );
    if (
      !current.rows.length ||
      !isDeepStrictEqual(
        pricingEvidence(current.rows[0].invoice_reporting),
        pricingEvidence(order.invoice_reporting),
      )
    )
      throw new ChannelError(
        "This order's pricing changed. Reload it to see its latest history.",
        409,
      );
    const result = await client.query<{
      id: string;
      actor: string | null;
      savedAt: string;
      source: string;
      before: unknown;
      after: unknown;
    }>(
      `SELECT a.id::text,a.actor,a.created_at::text AS "savedAt",a.reason AS source,
       a.before_value->'reporting' AS before,a.after_value->'reporting' AS after
       FROM app_shopify_channels.audit a WHERE a.shop_domain=$1
       AND a.action IN ('order_pricing','missing_merchandise_price')
       AND (a.before_value->>'orderId'=$2 OR a.after_value->>'orderId'=$2)
       ORDER BY a.id DESC LIMIT ${HISTORY_LIMIT + 1}`,
      [SHOP_DOMAIN, order.id],
    );
    const saved = storedDecision(order.invoice_reporting);
    const entries = result.rows.slice(0, HISTORY_LIMIT);
    const ids = [
      ...new Set([
        ...entries.map((entry) => actorId(entry.actor)),
        ...(saved ? [actorId(saved.actor)] : []),
      ]),
    ];
    const users = ids.length
      ? await client.query<PricingAuditActor>(
          `SELECT u.id::text AS id,
           coalesce(nullif(btrim(to_jsonb(u)->>'full_name'),''),nullif(btrim(to_jsonb(u)->>'name'),''),nullif(btrim(concat_ws(' ',to_jsonb(u)->>'first_name',to_jsonb(u)->>'last_name')),'')) AS name,
           u.email FROM public.users u WHERE u.id::text=ANY($1::text[])`,
          [ids],
        )
      : { rows: [] };
    const actors = new Map(users.rows.map((user) => [user.id, user]));
    const actor = (value: unknown): PricingAuditActor => {
      const id = actorId(value);
      return actors.get(id) ?? { id, name: null, email: null };
    };
    const pricingHistory: PricingAuditEntry[] = entries.map((entry) => ({
      id: entry.id,
      actor: actor(entry.actor),
      savedAt: entry.savedAt,
      source: entry.source,
      before: decision(entry.before),
      after: decision(entry.after),
    }));
    await client.query("COMMIT");
    return {
      pricingSavedBy: saved
        ? actor(saved.actor)
        : (pricingHistory[0]?.actor ?? null),
      pricingSavedAt:
        saved && validDate(saved.savedAt)
          ? saved.savedAt
          : (pricingHistory[0]?.savedAt ?? null),
      pricingHistory,
      pricingHistoryHasMore: result.rows.length > HISTORY_LIMIT,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
