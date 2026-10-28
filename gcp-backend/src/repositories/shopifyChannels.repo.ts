import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { SHOP_DOMAIN, BRAND } from "../services/dbacSales/filters";
import {
  addressKey,
  classify,
  fingerprint,
  signal,
  LABELS,
  type Account,
  type Binding,
  type Override,
  type Channel,
  type Evidence,
  type State,
} from "../services/shopifyChannels/classifier";
export class ChannelError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
const MAX_ORDERS = 100000;
type Client = Pick<PoolClient, "query">;
export async function loadChannelState(c: Client): Promise<State> {
  // These collections share one live read and the caller's transaction snapshot.
  // JSON preserves text Shopify IDs, nullable links, arrays and booleans without
  // the five separate network roundtrips of the previous individual queries.
  const result = await c.query<{
    revision: number | null;
    accounts: Account[];
    bindings: Binding[];
    overrides: Override[];
    resolutions: { order_id: string; evidence_hash: string }[];
  }>(
    `SELECT
      (SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1) AS revision,
      coalesce((SELECT jsonb_agg(a ORDER BY a.name) FROM (
        SELECT id::text AS id,name,channel,require_review AS "requireReview",revision,source
        FROM app_shopify_channels.accounts WHERE shop_domain=$1
      ) a),'[]'::jsonb) AS accounts,
      coalesce((SELECT jsonb_agg(b) FROM (
        SELECT customer_id::text AS "customerId",account_id::text AS "accountId",channel,
          require_review AS "requireReview",accepted_signals AS "acceptedSignals",source
        FROM app_shopify_channels.customer_links WHERE shop_domain=$1
      ) b),'[]'::jsonb) AS bindings,
      coalesce((SELECT jsonb_agg(o) FROM (
        SELECT order_id::text AS "orderId",account_id::text AS "accountId",channel
        FROM app_shopify_channels.order_overrides WHERE shop_domain=$1
      ) o),'[]'::jsonb) AS overrides,
      coalesce((SELECT jsonb_agg(r) FROM (
        SELECT order_id::text AS order_id,evidence_hash
        FROM app_shopify_channels.review_resolutions WHERE shop_domain=$1
      ) r),'[]'::jsonb) AS resolutions`,
    [SHOP_DOMAIN],
  );
  const { revision, accounts, bindings, overrides, resolutions } =
    result.rows[0];
  const s: State = {
    revision: revision ?? 0,
    accounts: new Map(accounts.map((a) => [a.id, a])),
    bindings: new Map(bindings.map((b) => [b.customerId, b])),
    overrides: new Map(overrides.map((o) => [o.orderId, o])),
    resolutions: new Map(resolutions.map((r) => [r.order_id, r.evidence_hash])),
    addressAccounts: new Map(),
  };
  if (s.bindings.size) s.addressAccounts = await loadAddressAccounts(c);
  return s;
}
async function loadAddressAccounts(c: Client, excludedCustomerId?: string) {
  const addresses = await c.query(
    `SELECT l.account_id,i.payload->'shippingAddress' AS shipping,i.payload->'billingAddress' AS billing FROM shopify_identity.order_contacts i JOIN app_shopify_channels.customer_links l ON l.shop_domain=i.shop_domain AND l.customer_id=i.customer_id WHERE i.shop_domain=$1 AND l.account_id IS NOT NULL${excludedCustomerId ? " AND l.customer_id<>$2" : ""}`,
    excludedCustomerId ? [SHOP_DOMAIN, excludedCustomerId] : [SHOP_DOMAIN],
  );
  const accounts: State["addressAccounts"] = new Map();
  for (const row of addresses.rows)
    for (const address of [row.shipping, row.billing]) {
      const key = addressKey(address);
      if (key) {
        const matches = accounts.get(key) ?? new Set<string>();
        matches.add(row.account_id);
        accounts.set(key, matches);
      }
    }
  return accounts;
}
export async function loadEvidence(
  c: Client,
  ids?: string[],
): Promise<Evidence[]> {
  if (ids && !ids.length) return [];
  const r = await c.query(
    `WITH titles AS (SELECT order_id,coalesce(jsonb_agg(DISTINCT title ORDER BY title) FILTER (WHERE title IS NOT NULL),'[]'::jsonb) AS names FROM serving.shopify_order_items WHERE shop_domain=$1 ${ids ? "AND order_id=ANY($3::text[])" : ""} GROUP BY order_id) SELECT o.order_id AS "orderId",coalesce(o.order_name,o.order_id) AS "orderNumber",o.order_date::text AS date,
    i.customer_id AS "customerId",i.entity_id IS NOT NULL AS "identityPresent",
    coalesce(nullif(c.payload->>'displayName',''),nullif(i.payload->'shippingAddress'->>'name','')) AS "customerName",
    coalesce(nullif(i.payload->'shippingAddress'->>'company',''),nullif(i.payload->'billingAddress'->>'company','')) AS company,
    i.payload->'shippingAddress' AS shipping,i.payload->'billingAddress' AS billing,
    coalesce(c.payload->'tags','[]'::jsonb) AS "customerTags",coalesce(i.payload->'tags','[]'::jsonb) AS "orderTags",
    coalesce(titles.names,'[]'::jsonb) AS "productTitles",
    coalesce(o.original_subtotal,o.current_subtotal)::text AS subtotal,
    coalesce(o.original_discount,o.current_discount,0)::text AS discounts,o.current_subtotal::text AS net,
    i.source_updated_at::text AS "identityUpdated",o.updated_at::text AS "financialUpdated"
    FROM serving.shopify_orders o LEFT JOIN titles ON titles.order_id=o.order_id LEFT JOIN shopify_identity.order_contacts i ON i.shop_domain=o.shop_domain AND i.entity_id='gid://shopify/Order/'||o.order_id
    LEFT JOIN shopify_identity.customers c ON c.shop_domain=i.shop_domain AND c.entity_id=i.customer_id
    WHERE o.shop_domain=$1 AND o.brand_id=$2 AND o.is_test IS NOT TRUE ${ids ? "AND o.order_id=ANY($3::text[])" : ""}
    ORDER BY o.order_date DESC,o.order_id DESC LIMIT ${MAX_ORDERS + 1}`,
    ids ? [SHOP_DOMAIN, BRAND, ids] : [SHOP_DOMAIN, BRAND],
  );
  if (r.rows.length > MAX_ORDERS)
    throw new ChannelError(
      "Too many orders to classify. Narrow the selection.",
      422,
    );
  return r.rows.map((row) => {
    const { subtotal, discounts, net, ...rest } = row;
    return {
      ...rest,
      merchandiseValue:
        subtotal == null
          ? null
          : Math.round((Number(subtotal) + Number(discounts)) * 100) / 100,
      netMerchandise: net == null ? null : Number(net),
    };
  });
}
async function read<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await c.query("SET LOCAL statement_timeout='25s'");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    if (["42P01", "3F000", "42501"].includes((e as { code: string }).code))
      throw new ChannelError(
        "Category mapping is not installed or accessible in this database.",
        503,
      );
    throw e;
  } finally {
    c.release();
  }
}
export async function classifyOrders(ids: string[], client?: PoolClient) {
  const fn = async (c: PoolClient) => {
    const s = await loadChannelState(c);
    const evidence = await loadEvidence(c, ids);
    return new Map(evidence.map((e) => [e.orderId, classify(e, s)]));
  };
  return client ? fn(client) : read(fn);
}
export function getChannelAccounts() {
  return read(async (c) => {
    const [revision, accounts] = await Promise.all([
      c.query(
        "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1",
        [SHOP_DOMAIN],
      ),
      c.query(
        `SELECT a.id,a.name,a.channel,a.require_review AS "requireReview",a.revision,a.source,
        coalesce(l.customer_count,0)::int AS "customerCount"
        FROM app_shopify_channels.accounts a
        LEFT JOIN (
          SELECT shop_domain,account_id,count(*) AS customer_count
          FROM app_shopify_channels.customer_links
          WHERE shop_domain=$1 AND account_id IS NOT NULL
          GROUP BY shop_domain,account_id
        ) l ON l.shop_domain=a.shop_domain AND l.account_id=a.id
        WHERE a.shop_domain=$1 ORDER BY a.name,a.id`,
        [SHOP_DOMAIN],
      ),
    ]);
    return {
      revision: revision.rows[0]?.revision ?? 0,
      accounts: accounts.rows,
      categories: Object.entries(LABELS).map(([id, label]) => ({ id, label })),
    };
  });
}
export function lookupChannelOrder(q: string, kind: string) {
  if (kind !== "number" && kind !== "id")
    throw new ChannelError("Choose order number or Shopify ID.");
  const value =
    kind === "number"
      ? q.trim().replace(/^#/, "")
      : q.trim().replace(/^gid:\/\/shopify\/Order\//, "");
  if (!/^\d{1,25}$/.test(value))
    throw new ChannelError("Enter a valid order number or Shopify order ID.");
  return read(async (c) => {
    const ids = await c.query(
      `SELECT order_id FROM serving.shopify_orders WHERE shop_domain=$1 AND brand_id=$2 AND ${kind === "id" ? "order_id=$3" : "ltrim(order_name,'#')=$3"} AND is_test IS NOT TRUE LIMIT 10`,
      [SHOP_DOMAIN, BRAND, value],
    );
    const s = await loadChannelState(c);
    return {
      revision: s.revision,
      orders: (
        await loadEvidence(
          c,
          ids.rows.map((r) => r.order_id),
        )
      ).map((e) => classify(e, s)),
    };
  });
}
export function getChannelReview(
  page: number,
  pageSize: number,
  q: string,
  status: string,
) {
  return read(async (c) => {
    const s = await loadChannelState(c),
      evidence = await loadEvidence(c);
    const grouped = new Map<string, ReturnType<typeof classify>[]>();
    for (const e of evidence) {
      const o = classify(e, s);
      if (status !== "all" && !o.reviewNeeded) continue;
      if (
        q &&
        ![o.orderNumber, o.customerName, o.company, o.accountName]
          .join(" ")
          .toLowerCase()
          .includes(q.toLowerCase())
      )
        continue;
      const key = o.customerId ?? `order:${o.orderId}`;
      const rows = grouped.get(key) ?? [];
      rows.push(o);
      grouped.set(key, rows);
    }
    const groups = [...grouped]
      .map(([key, orders]) => {
        const first = orders[0];
        return {
          key,
          customerId: first.customerId,
          customerName: first.customerName,
          company: first.company,
          accountId: first.accountId,
          accountName: first.accountName,
          channel: orders.every((o) => o.channel === first.channel)
            ? first.channel
            : "unclassified",
          reasons: [...new Set(orders.flatMap((o) => o.reasons))],
          suggestedChannel: first.suggestedChannel,
          suggestedAccountId: first.suggestedAccountId,
          orderCount: orders.length,
          merchandiseValue: orders.some((o) => o.merchandiseValue === null)
            ? null
            : Math.round(
                orders.reduce((v, o) => v + (o.merchandiseValue ?? 0), 0) * 100,
              ) / 100,
          priority: orders.some(
            (o) =>
              (o.merchandiseValue ?? 0) > 150 ||
              o.reasons.includes("missing_invoice_amount") ||
              o.reasons.includes("conflicting_evidence"),
          ),
          orders: orders.slice(0, 100),
          moreOrders: orders.length > 100,
        };
      })
      .sort(
        (a, b) =>
          Number(b.priority) - Number(a.priority) ||
          (b.merchandiseValue ?? 0) - (a.merchandiseValue ?? 0),
      );
    return {
      revision: s.revision,
      total: groups.length,
      groups: groups.slice((page - 1) * pageSize, page * pageSize),
    };
  });
}
export type Assignment = {
  target: "customer" | "order" | "account" | "acknowledge";
  customerId?: string;
  orderId?: string;
  accountId?: string;
  channel?: Channel | null;
  name?: string;
  requireReview?: boolean;
  clear?: boolean;
  reason: string;
};
function normalizedAccountName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}
export function validateAssignment(v: unknown): Assignment {
  if (!v || typeof v !== "object")
    throw new ChannelError("Choose an assignment.");
  const b = v as Record<string, unknown>;
  if (
    !["customer", "order", "account", "acknowledge"].includes(String(b.target))
  )
    throw new ChannelError("Choose a valid assignment target.");
  if (typeof b.reason !== "string" || !b.reason.trim() || b.reason.length > 500)
    throw new ChannelError("Add a short reason (up to 500 characters).");
  if (b.channel != null && !Object.hasOwn(LABELS, String(b.channel)))
    throw new ChannelError("Choose a valid category.");
  for (const k of ["clear", "requireReview"])
    if (b[k] !== undefined && typeof b[k] !== "boolean")
      throw new ChannelError("Invalid review setting.");
  if (
    b.target === "customer" &&
    (typeof b.customerId !== "string" ||
      !/^gid:\/\/shopify\/Customer\/\d+$/.test(b.customerId))
  )
    throw new ChannelError("Choose a captured customer.");
  if (
    ["order", "acknowledge"].includes(String(b.target)) &&
    (typeof b.orderId !== "string" || !/^\d+$/.test(b.orderId))
  )
    throw new ChannelError("Choose a captured order.");
  if (
    b.accountId != null &&
    (typeof b.accountId !== "string" || b.accountId.length > 100)
  )
    throw new ChannelError("Choose an account.");
  if (
    b.target === "account" &&
    (typeof b.name !== "string" ||
      !b.name.trim() ||
      b.name.length > 150 ||
      !b.channel ||
      b.clear)
  )
    throw new ChannelError("Enter an account name and category.");
  if (!b.clear && b.target === "order" && !b.channel)
    throw new ChannelError("Choose the order category.");
  if (!b.clear && b.target === "customer" && !b.channel && !b.accountId)
    throw new ChannelError("Choose an account or category.");
  return {
    target: b.target as Assignment["target"],
    reason: b.reason.trim(),
    ...(b.customerId ? { customerId: b.customerId as string } : {}),
    ...(b.orderId ? { orderId: b.orderId as string } : {}),
    ...(b.accountId ? { accountId: b.accountId as string } : {}),
    ...(b.channel !== undefined
      ? { channel: b.channel as Channel | null }
      : {}),
    ...(b.name ? { name: normalizedAccountName(b.name as string) } : {}),
    ...(b.requireReview !== undefined
      ? { requireReview: b.requireReview as boolean }
      : {}),
    ...(b.clear ? { clear: true } : {}),
  };
}
function proposedState(s: State, b: Assignment, evidence: Evidence[]): State {
  const next = {
    ...s,
    accounts: new Map(s.accounts),
    bindings: new Map(s.bindings),
    overrides: new Map(s.overrides),
    resolutions: new Map(s.resolutions),
  };
  if (b.accountId && !s.accounts.has(b.accountId) && b.target !== "account")
    throw new ChannelError("Account does not exist.", 404);
  if (b.target === "customer") {
    if (b.clear) next.bindings.delete(b.customerId!);
    else
      next.bindings.set(b.customerId!, {
        customerId: b.customerId!,
        accountId: b.accountId ?? null,
        channel: b.channel ?? null,
        requireReview: b.requireReview ?? false,
        acceptedSignals: [
          ...new Set(
            evidence.filter((e) => e.customerId === b.customerId).map(signal),
          ),
        ],
        source: "admin",
      });
  } else if (b.target === "order") {
    if (b.clear) next.overrides.delete(b.orderId!);
    else
      next.overrides.set(b.orderId!, {
        orderId: b.orderId!,
        accountId: b.accountId ?? null,
        channel: b.channel!,
      });
  } else if (b.target === "account") {
    const previous = b.accountId ? s.accounts.get(b.accountId) : undefined;
    if (b.accountId && !previous)
      throw new ChannelError("Account does not exist.", 404);
    const name = normalizedAccountName(b.name!);
    if (
      [...s.accounts.values()].some(
        (account) =>
          account.id !== b.accountId &&
          normalizedAccountName(account.name).toLowerCase() ===
            name.toLowerCase(),
      )
    )
      throw new ChannelError("A company with that name already exists.", 409);
    next.accounts.set(b.accountId ?? "new", {
      id: b.accountId ?? "new",
      name,
      channel: b.channel!,
      requireReview: b.requireReview ?? false,
      revision: (previous?.revision ?? 0) + 1,
      source: "admin",
    });
  } else if (b.target === "acknowledge") {
    const e = evidence.find((e) => e.orderId === b.orderId);
    if (!e) throw new ChannelError("Order not found.", 404);
    const result = classify(e, s);
    if (result.channel === "unclassified" && !b.clear)
      throw new ChannelError(
        "Assign a category before acknowledging a financial flag.",
      );
    if (b.clear) next.resolutions.delete(b.orderId!);
    else next.resolutions.set(b.orderId!, result.evidenceHash);
  }
  return next;
}
async function proposedAssignmentState(
  c: Client,
  s: State,
  b: Assignment,
  evidence: Evidence[],
) {
  const next = proposedState(s, b, evidence);
  // An address associated only with this link stops suggesting its company
  // after removal. Other linked customers can still support that address.
  if (
    b.target === "customer" &&
    b.clear &&
    s.bindings.get(b.customerId!)?.accountId
  )
    next.addressAccounts = next.bindings.size
      ? await loadAddressAccounts(c, b.customerId)
      : new Map();
  return next;
}
function previewResult(
  s: State,
  b: Assignment,
  evidence: Evidence[],
  next: State,
) {
  const moves = new Map<
    string,
    { from: Channel; to: Channel; orders: number; value: number | null }
  >();
  let affectedOrders = 0,
    preservedOverrides = 0;
  let value = 0,
    missing = false;
  for (const e of evidence) {
    const affected =
      b.target === "customer"
        ? e.customerId === b.customerId
        : b.target === "account"
          ? Boolean(
              b.accountId &&
              s.bindings.get(e.customerId ?? "")?.accountId === b.accountId,
            )
          : e.orderId === b.orderId;
    if (!affected) continue;
    if (
      (b.target === "customer" || b.target === "account") &&
      s.overrides.has(e.orderId)
    ) {
      preservedOverrides++;
      continue;
    }
    affectedOrders++;
    missing ||= e.merchandiseValue === null;
    value += e.merchandiseValue ?? 0;
    const from = classify(e, s).channel,
      to = classify(e, next).channel,
      k = `${from}:${to}`,
      m = moves.get(k) ?? { from, to, orders: 0, value: 0 };
    m.orders++;
    m.value =
      e.merchandiseValue === null || m.value === null
        ? null
        : Math.round((m.value + e.merchandiseValue) * 100) / 100;
    moves.set(k, m);
  }
  const token = fingerprint({
    revision: s.revision,
    assignment: b,
    moves: [...moves.values()],
    evidence: evidence.map((e) => [
      e.orderId,
      e.customerId,
      e.identityUpdated,
      e.financialUpdated,
      signal(e),
      e.merchandiseValue,
      e.shipping,
      e.billing,
      e.productTitles,
    ]),
  });
  return {
    revision: s.revision,
    token,
    affectedOrders,
    preservedOverrides,
    merchandiseValue: missing ? null : Math.round(value * 100) / 100,
    moves: [...moves.values()],
  };
}
async function assignmentEvidence(c: Client, b: Assignment) {
  if (b.target === "account") return b.accountId ? loadEvidence(c) : [];
  if (b.target === "order" || b.target === "acknowledge") {
    const rows = await loadEvidence(c, [b.orderId!]);
    if (!rows.length) throw new ChannelError("Order not found.", 404);
    return rows;
  }
  const found = await c.query(
    "SELECT entity_id FROM shopify_identity.customers WHERE shop_domain=$1 AND entity_id=$2",
    [SHOP_DOMAIN, b.customerId],
  );
  if (!found.rows.length) throw new ChannelError("Customer not found.", 404);
  const ids = await c.query(
    "SELECT split_part(entity_id,'/',5) AS id FROM shopify_identity.order_contacts WHERE shop_domain=$1 AND customer_id=$2",
    [SHOP_DOMAIN, b.customerId],
  );
  return loadEvidence(
    c,
    ids.rows.map((r) => r.id),
  );
}
async function assignmentState(c: Client, b: Assignment): Promise<State> {
  if (b.target !== "account" || b.accountId) return loadChannelState(c);
  const [revision, accounts] = await Promise.all([
    c.query(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1",
      [SHOP_DOMAIN],
    ),
    c.query(
      'SELECT id,name,channel,require_review AS "requireReview",revision,source FROM app_shopify_channels.accounts WHERE shop_domain=$1 ORDER BY name',
      [SHOP_DOMAIN],
    ),
  ]);
  return {
    revision: revision.rows[0]?.revision ?? 0,
    accounts: new Map(accounts.rows.map((account) => [account.id, account])),
    bindings: new Map(),
    overrides: new Map(),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
}
export function previewAssignment(b: Assignment) {
  return read(async (c) => {
    const state = await assignmentState(c, b);
    const evidence = await assignmentEvidence(c, b);
    const next = await proposedAssignmentState(c, state, b, evidence);
    return previewResult(state, b, evidence, next);
  });
}
export async function saveAssignment(
  b: Assignment,
  expectedRevision: unknown,
  previewToken: unknown,
  actor: string,
) {
  if (
    !Number.isSafeInteger(expectedRevision) ||
    typeof previewToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(previewToken)
  )
    throw new ChannelError("Preview the changes before saving.");
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await c.query("SET LOCAL statement_timeout='30s'");
    await c.query(
      "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
      [SHOP_DOMAIN],
    );
    const s = await assignmentState(c, b),
      e = await assignmentEvidence(c, b),
      next = await proposedAssignmentState(c, s, b, e),
      preview = previewResult(s, b, e, next);
    if (s.revision !== expectedRevision || preview.token !== previewToken)
      throw new ChannelError(
        "The data or mappings changed. Refresh the preview before saving.",
        409,
      );
    let before: unknown, after: unknown;
    if (b.target === "customer") {
      before = s.bindings.get(b.customerId!) ?? null;
      after = next.bindings.get(b.customerId!) ?? null;
      if (b.clear)
        await c.query(
          "DELETE FROM app_shopify_channels.customer_links WHERE shop_domain=$1 AND customer_id=$2",
          [SHOP_DOMAIN, b.customerId],
        );
      else {
        const v = after as Binding;
        await c.query(
          `INSERT INTO app_shopify_channels.customer_links(shop_domain,customer_id,account_id,channel,require_review,accepted_signals,source) VALUES($1,$2,$3,$4,$5,$6,'admin') ON CONFLICT(shop_domain,customer_id) DO UPDATE SET account_id=EXCLUDED.account_id,channel=EXCLUDED.channel,require_review=EXCLUDED.require_review,accepted_signals=EXCLUDED.accepted_signals,source='admin',updated_at=now()`,
          [
            SHOP_DOMAIN,
            v.customerId,
            v.accountId,
            v.channel,
            v.requireReview,
            v.acceptedSignals,
          ],
        );
      }
    } else if (b.target === "order") {
      before = s.overrides.get(b.orderId!) ?? null;
      after = next.overrides.get(b.orderId!) ?? null;
      if (b.clear)
        await c.query(
          "DELETE FROM app_shopify_channels.order_overrides WHERE shop_domain=$1 AND order_id=$2",
          [SHOP_DOMAIN, b.orderId],
        );
      else
        await c.query(
          `INSERT INTO app_shopify_channels.order_overrides(shop_domain,order_id,account_id,channel) VALUES($1,$2,$3,$4) ON CONFLICT(shop_domain,order_id) DO UPDATE SET account_id=EXCLUDED.account_id,channel=EXCLUDED.channel,updated_at=now()`,
          [SHOP_DOMAIN, b.orderId, b.accountId ?? null, b.channel],
        );
    } else if (b.target === "account") {
      const id = b.accountId ?? randomUUID();
      before = s.accounts.get(id) ?? null;
      after = { ...next.accounts.get(b.accountId ?? "new"), id };
      await c.query(
        `INSERT INTO app_shopify_channels.accounts(shop_domain,id,name,channel,require_review,source) VALUES($1,$2,$3,$4,$5,'admin') ON CONFLICT(shop_domain,id) DO UPDATE SET name=EXCLUDED.name,channel=EXCLUDED.channel,require_review=EXCLUDED.require_review,source='admin',revision=app_shopify_channels.accounts.revision+1,updated_at=now()`,
        [
          SHOP_DOMAIN,
          id,
          normalizedAccountName(b.name!),
          b.channel,
          b.requireReview ?? false,
        ],
      );
    } else {
      before = s.resolutions.get(b.orderId!) ?? null;
      after = next.resolutions.get(b.orderId!) ?? null;
      if (b.clear)
        await c.query(
          "DELETE FROM app_shopify_channels.review_resolutions WHERE shop_domain=$1 AND order_id=$2",
          [SHOP_DOMAIN, b.orderId],
        );
      else
        await c.query(
          "INSERT INTO app_shopify_channels.review_resolutions(shop_domain,order_id,evidence_hash) VALUES($1,$2,$3) ON CONFLICT(shop_domain,order_id) DO UPDATE SET evidence_hash=EXCLUDED.evidence_hash,resolved_at=now()",
          [SHOP_DOMAIN, b.orderId, after],
        );
    }
    const revision = s.revision + 1;
    await c.query(
      "UPDATE app_shopify_channels.revisions SET revision=$2 WHERE shop_domain=$1",
      [SHOP_DOMAIN, revision],
    );
    await c.query(
      "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,before_value,after_value) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        SHOP_DOMAIN,
        revision,
        actor,
        b.target,
        b.reason,
        JSON.stringify(
          b.target === "acknowledge"
            ? { orderId: b.orderId, evidenceHash: before }
            : before,
        ),
        JSON.stringify(
          b.target === "acknowledge"
            ? { orderId: b.orderId, evidenceHash: after }
            : after,
        ),
      ],
    );
    await c.query("COMMIT");
    return { revision, decision: after };
  } catch (e) {
    await c.query("ROLLBACK");
    if ((e as { code: string }).code === "40001")
      throw new ChannelError(
        "Another administrator updated the mappings. Refresh your preview.",
        409,
      );
    if ((e as { code: string }).code === "23505")
      throw new ChannelError("An account with that name already exists.", 409);
    throw e;
  } finally {
    c.release();
  }
}
export function validateAuditCustomerId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !/^gid:\/\/shopify\/Customer\/\d{1,25}$/.test(value)
  )
    throw new ChannelError("Choose a valid customer for mapping history.");
  return value;
}
export function getChannelAudit(customerId?: string) {
  return read(
    async (c) =>
      (
        await c.query(
          `SELECT a.id,a.revision,a.actor,a.action,a.reason,a.before_value AS before,a.after_value AS after,a.created_at AS "createdAt",
          jsonb_build_object('id',a.actor,'name',coalesce(
            nullif(btrim(to_jsonb(u)->>'full_name'),''),
            nullif(btrim(to_jsonb(u)->>'name'),''),
            nullif(btrim(concat_ws(' ',to_jsonb(u)->>'first_name',to_jsonb(u)->>'last_name')),'')),
            'email',nullif(btrim(u.email),'')) AS "actorDetails"
          FROM app_shopify_channels.audit a
          LEFT JOIN public.users u ON u.id::text=a.actor
          WHERE a.shop_domain=$1${customerId ? " AND (a.before_value->>'customerId'=$2 OR a.after_value->>'customerId'=$2)" : ""}
          ORDER BY a.id DESC LIMIT 100`,
          customerId ? [SHOP_DOMAIN, customerId] : [SHOP_DOMAIN],
        )
      ).rows,
  );
}
