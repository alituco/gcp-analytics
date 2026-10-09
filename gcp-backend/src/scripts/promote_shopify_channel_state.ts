/** Initial dev → prod copy of app-owned decisions. Never copies Shopify facts.
 * Dry run: --source-env staging.env --target-env .env --artifact /private/plan.json
 * Apply: same arguments plus --apply --expected-plan-digest <dry-run digest>
 * Artifacts contain private decision/evidence data; keep them outside the repo.
 */
import { createHash } from "node:crypto";
import { readFile, open, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { parse } from "dotenv";
import { Client, type ClientConfig } from "pg";
import { BRAND, SHOP_DOMAIN } from "../services/dbacSales/filters";
import type { OrderRow } from "../services/dbacSales/summary";
import { financialHistory } from "../services/dbacSales/financialHistory";
import {
  invoiceFinancialHash,
  invoiceRecord,
  invoicePolicy,
  orderPricingDecision,
  merchandiseResolution,
} from "../services/dbacSales/invoiceValues";
import { invoiceDateEvidence } from "../services/dbacSales/reportingDates";
import {
  workbookExclusion,
  workbookReviewState,
} from "../services/dbacSales/workbookExclusions";
import {
  addressKey,
  classify,
  type Address,
  type Channel,
  type Evidence,
  type State,
} from "../services/shopifyChannels/classifier";

type Row = Record<string, unknown>;
const TABLES = [
  "accounts",
  "customer_links",
  "order_overrides",
  "review_resolutions",
  "revisions",
  "audit",
] as const;
type Table = (typeof TABLES)[number];
const COLUMNS: Record<Table, string[]> = {
  accounts: [
    "shop_domain",
    "id",
    "name",
    "channel",
    "require_review",
    "revision",
    "source",
    "updated_at",
  ],
  customer_links: [
    "shop_domain",
    "customer_id",
    "account_id",
    "channel",
    "require_review",
    "accepted_signals",
    "source",
    "updated_at",
  ],
  order_overrides: [
    "shop_domain",
    "order_id",
    "account_id",
    "channel",
    "updated_at",
  ],
  review_resolutions: [
    "shop_domain",
    "order_id",
    "evidence_hash",
    "resolved_at",
  ],
  revisions: ["shop_domain", "revision"],
  audit: [
    "id",
    "shop_domain",
    "revision",
    "actor",
    "action",
    "reason",
    "before_value",
    "after_value",
    "created_at",
  ],
};
const REQUIRED: Record<string, string[]> = {
  "serving.shopify_orders": [
    "brand_id",
    "shop_domain",
    "order_id",
    "order_name",
    "order_date",
    "currency",
    "financial_status",
    "fulfillment_status",
    "is_test",
    "cancelled_at",
    "taxes_included",
    "current_subtotal",
    "current_total",
    "current_discount",
    "original_subtotal",
    "original_discount",
    "refunded_amount",
    "shipping_amount",
    "current_tax",
    "source_name",
    "sales_channel",
    "order_tags",
    "order_snapshot_id",
    "source_metadata_snapshot_id",
    "updated_at",
    "financial_history_version",
    "financial_order_updated_at",
    "financial_captured_at",
    "financial_history",
    "financial_first_event_date",
    "financial_last_event_date",
  ],
  "serving.shopify_order_items": ["shop_domain", "order_id", "title"],
  "shopify_identity.customers": ["shop_domain", "entity_id", "payload"],
  "shopify_identity.order_contacts": [
    "shop_domain",
    "entity_id",
    "customer_id",
    "payload",
    "source_updated_at",
  ],
};
export type Endpoint = { identity: string; host: string; config: ClientConfig };
export function endpointFromEnv(
  text: string,
  kind: "source" | "target",
): Endpoint {
  const env = parse(text); // Never dotenv.config(): both connections must remain independent.
  let config: ClientConfig;
  if (kind === "source") {
    for (const key of ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"])
      if (!env[key]?.trim()) throw new Error(`Missing source ${key}.`);
    config = {
      host: env.PGHOST,
      database: env.PGDATABASE,
      user: env.PGUSER,
      password: env.PGPASSWORD,
      port: Number(env.PGPORT || "5432"),
    };
  } else {
    if (!env.DATABASE_URL) throw new Error("Missing target DATABASE_URL.");
    let url: URL;
    try {
      url = new URL(env.DATABASE_URL);
    } catch {
      throw new Error("Invalid target DATABASE_URL.");
    }
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      !url.password ||
      url.pathname.length < 2
    )
      throw new Error(
        "Target DATABASE_URL must explicitly identify host, database, user and password.",
      );
    config = {
      host: url.hostname,
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      port: Number(url.port || "5432"),
    };
  }
  if (
    !Number.isInteger(config.port) ||
    config.port! < 1 ||
    config.port! > 65535
  )
    throw new Error("Invalid database port.");
  const host = String(config.host).toLowerCase().replace(/\.$/, "");
  return {
    host,
    identity: digest({ host, port: config.port, database: config.database }),
    config: {
      ...config,
      host,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 15000,
      application_name: "shopify-channel-initial-promotion",
    },
  };
}
export function assertDistinctEndpoints(
  source: Pick<Endpoint, "host">,
  target: Pick<Endpoint, "host">,
) {
  // Neon exposes both direct and pooler aliases for one database endpoint.
  const normalize = (host: string) =>
    host
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/-pooler(?=\.)/, "");
  if (normalize(source.host) === normalize(target.host))
    throw new Error("Source and target must have distinct database hosts.");
}
export function digest(value: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, canonical(x)]),
      );
    return v;
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}
export type Snapshot = {
  schema: {
    appSchema: boolean;
    invoiceReporting: boolean;
    tables: string[];
    missingRequired: string[];
  };
  tableCounts: Record<string, number>;
  tables: Record<Table, Row[]>;
  nonemptyReporting: number;
  orders: OrderRow[];
  evidence: Evidence[];
  customers: string[];
  addresses: {
    customer_id: string;
    shipping: Address | null;
    billing: Address | null;
  }[];
};
export type Issue = {
  code: string;
  orderId?: string;
  customerId?: string;
  detail?: string;
};
export function proposedState(
  snapshot: Snapshot,
  mappings = snapshot.tables,
): State {
  const state: State = {
    revision: Number(mappings.revisions[0]?.revision ?? 0),
    accounts: new Map(
      mappings.accounts.map((r) => [
        String(r.id),
        {
          id: String(r.id),
          name: String(r.name),
          channel: r.channel as Channel,
          requireReview: r.require_review === true,
          revision: Number(r.revision),
          source: String(r.source),
        },
      ]),
    ),
    bindings: new Map(
      mappings.customer_links.map((r) => [
        String(r.customer_id),
        {
          customerId: String(r.customer_id),
          accountId: r.account_id as string | null,
          channel: r.channel as Channel | null,
          requireReview: r.require_review === true,
          acceptedSignals: r.accepted_signals as string[],
          source: String(r.source),
        },
      ]),
    ),
    overrides: new Map(
      mappings.order_overrides.map((r) => [
        String(r.order_id),
        {
          orderId: String(r.order_id),
          accountId: r.account_id as string | null,
          channel: r.channel as Channel,
        },
      ]),
    ),
    resolutions: new Map(
      mappings.review_resolutions.map((r) => [
        String(r.order_id),
        String(r.evidence_hash),
      ]),
    ),
    addressAccounts: new Map(),
  };
  for (const row of snapshot.addresses) {
    const account = state.bindings.get(row.customer_id)?.accountId;
    if (!account) continue;
    for (const a of [row.shipping, row.billing]) {
      const key = addressKey(a);
      if (key) {
        const set = state.addressAccounts.get(key) ?? new Set<string>();
        set.add(account);
        state.addressAccounts.set(key, set);
      }
    }
  }
  return state;
}
function reportingObject(order: OrderRow): Row | null {
  const r = order.invoice_reporting;
  return r && typeof r === "object" && !Array.isArray(r) ? (r as Row) : null;
}
export function validatePromotion(
  source: Snapshot,
  target: Snapshot,
): { blockers: Issue[]; harmlessChangedOrders: string[] } {
  const blockers: Issue[] = [];
  const add = (code: string, orderId?: string, detail?: string) =>
    blockers.push({
      code,
      ...(orderId ? { orderId } : {}),
      ...(detail ? { detail } : {}),
    });
  for (const detail of source.schema.missingRequired)
    add("source_required_schema_missing", undefined, detail);
  for (const detail of target.schema.missingRequired)
    add("target_required_schema_missing", undefined, detail);
  for (const [table, count] of Object.entries(target.tableCounts))
    if (count) add("target_mapping_not_empty", undefined, table);
  if (target.nonemptyReporting) add("target_reporting_not_empty");
  if (
    !source.schema.invoiceReporting ||
    !source.orders.some(
      (o) => reportingObject(o) && Object.keys(reportingObject(o)!).length,
    )
  )
    add("source_reporting_empty");
  if (source.tables.revisions.length !== 1)
    add("source_revision_missing_or_duplicate");
  for (const rows of Object.values(source.tables))
    for (const row of rows)
      if (row.shop_domain !== SHOP_DOMAIN) add("source_wrong_shop");
  const customers = new Set(target.customers),
    sourceCustomers = new Set(source.customers);
  for (const link of source.tables.customer_links) {
    const customerId = String(link.customer_id);
    if (!customers.has(customerId) || !sourceCustomers.has(customerId))
      blockers.push({ code: "mapped_customer_missing", customerId });
  }
  const targetOrders = new Map(target.orders.map((o) => [o.id, o]));
  const sourceEvidence = new Map(source.evidence.map((e) => [e.orderId, e]));
  const targetEvidence = new Map(target.evidence.map((e) => [e.orderId, e]));
  const sourceState = proposedState(source),
    targetState = proposedState(target, source.tables);
  const harmlessChangedOrders: string[] = [];
  for (const s of source.orders) {
    const t = targetOrders.get(s.id),
      se = sourceEvidence.get(s.id),
      te = targetEvidence.get(s.id);
    if (!t) {
      add("target_order_missing", s.id);
      continue;
    }
    if (!se?.identityPresent || !te?.identityPresent)
      add("order_identity_missing", s.id);
    if (se?.customerId !== te?.customerId) add("order_customer_conflict", s.id);
    if (s.currency !== t.currency || !s.currency)
      add("order_currency_conflict", s.id);
    const reporting = reportingObject(s);
    const hasReporting = reporting && Object.keys(reporting).length > 0;
    const proposed = { ...t, invoice_reporting: s.invoice_reporting };
    const sc = se ? classify(se, sourceState) : undefined,
      tc = te ? classify(te, targetState) : undefined;
    if (
      sc &&
      tc &&
      (sc.channel !== tc.channel ||
        sc.accountId !== tc.accountId ||
        sc.requireReview !== tc.requireReview)
    )
      add("classification_conflict", s.id);
    if (hasReporting) {
      if (invoiceFinancialHash(s) !== invoiceFinancialHash(t))
        add("financial_content_conflict", s.id);
      else if (
        digest({ ...s, invoice_reporting: null }) !==
        digest({ ...t, invoice_reporting: null })
      )
        harmlessChangedOrders.push(s.id);
      const sh = financialHistory(s),
        th = financialHistory(t);
      if (sh.complete !== th.complete)
        add("financial_completeness_conflict", s.id);
      if (
        reporting.freight !== undefined &&
        (!invoiceRecord(s) || !invoiceRecord(proposed))
      )
        add("invalid_freight_evidence", s.id);
      if (
        reporting.dateEvidence !== undefined &&
        (!invoiceDateEvidence(s) || !invoiceDateEvidence(proposed))
      )
        add("invalid_invoice_date", s.id);
      if (
        reporting.workbookExclusion !== undefined &&
        (!workbookExclusion(s, sc) || !workbookExclusion(proposed, tc))
      )
        add("invalid_workbook_exclusion", s.id);
      if (reporting.workbookReview !== undefined) {
        const sr = workbookReviewState(s, sc),
          tr = workbookReviewState(proposed, tc);
        if (
          !sh.complete ||
          !th.complete ||
          sr.stale ||
          tr.stale ||
          sr.state !== tr.state
        )
          add("stale_workbook_review", s.id);
      }
      if (
        reporting.pricingDecision !== undefined ||
        reporting.merchandiseResolution !== undefined
      ) {
        const sp = invoicePolicy(s, sh.events, sc?.channel === "fh_roasted"),
          tp = invoicePolicy(proposed, th.events, tc?.channel === "fh_roasted");
        if (
          !sh.complete ||
          !th.complete ||
          (reporting.pricingDecision !== undefined &&
            (!orderPricingDecision(s) ||
              !orderPricingDecision(proposed) ||
              sp.activeMode === "default" ||
              tp.activeMode !== sp.activeMode)) ||
          (reporting.merchandiseResolution !== undefined &&
            (!merchandiseResolution(s) ||
              !merchandiseResolution(proposed) ||
              !sp.merchandiseResolution ||
              !tp.merchandiseResolution))
        )
          add("stale_pricing_decision", s.id);
      }
    } else if (
      s.invoice_reporting !== null &&
      s.invoice_reporting !== undefined &&
      !reporting
    )
      add("malformed_reporting", s.id);
    if (
      sourceState.resolutions.has(s.id) &&
      (!sc ||
        !tc ||
        sc.evidenceHash !== sourceState.resolutions.get(s.id) ||
        tc.evidenceHash !== sourceState.resolutions.get(s.id))
    )
      add("stale_channel_resolution", s.id);
  }
  for (const row of [
    ...source.tables.order_overrides,
    ...source.tables.review_resolutions,
  ])
    if (!source.orders.some((o) => o.id === row.order_id))
      add("mapped_source_order_missing", String(row.order_id));
  return { blockers, harmlessChangedOrders };
}

async function inspect(
  c: Client,
): Promise<Pick<Snapshot, "schema" | "tableCounts" | "nonemptyReporting">> {
  const rows = (
    await c.query<{
      table_schema: string;
      table_name: string;
      column_name: string;
    }>(
      "SELECT table_schema,table_name,column_name FROM information_schema.columns WHERE table_schema=ANY($1::text[]) ORDER BY table_schema,table_name,column_name",
      [["serving", "shopify_identity", "app_shopify_channels"]],
    )
  ).rows;
  const columns = new Set(
    rows.map((r) => `${r.table_schema}.${r.table_name}.${r.column_name}`),
  );
  const tables = [
    ...new Set(
      rows
        .filter((r) => r.table_schema === "app_shopify_channels")
        .map((r) => r.table_name),
    ),
  ].sort();
  const tableCounts: Record<string, number> = {};
  for (const table of tables) {
    // Names are catalog-sourced and quoted, never interpolated unescaped.
    const quoted = '"' + table.replaceAll('"', '""') + '"';
    tableCounts[table] = Number(
      (
        await c.query(
          `SELECT count(*)::text AS count FROM app_shopify_channels.${quoted}`,
        )
      ).rows[0].count,
    );
  }
  const invoiceReporting = columns.has(
    "serving.shopify_orders.invoice_reporting",
  );
  return {
    schema: {
      appSchema: (
        await c.query(
          "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='app_shopify_channels') AS present",
        )
      ).rows[0].present,
      invoiceReporting,
      tables,
      missingRequired: Object.entries(REQUIRED).flatMap(([table, cols]) =>
        cols
          .filter((col) => !columns.has(`${table}.${col}`))
          .map((col) => `${table}.${col}`),
      ),
    },
    tableCounts,
    nonemptyReporting: invoiceReporting
      ? Number(
          (
            await c.query(
              "SELECT count(*)::text AS count FROM serving.shopify_orders WHERE invoice_reporting IS NOT NULL AND invoice_reporting <> '{}'::jsonb",
            )
          ).rows[0].count,
        )
      : 0,
  };
}
async function readOrders(
  c: Client,
  ids: string[],
  invoiceReporting: boolean,
): Promise<OrderRow[]> {
  return (
    await c.query<OrderRow>(
      `SELECT order_id AS id,order_name AS name,order_date::text AS date,currency,financial_status AS payment_status,fulfillment_status,is_test,cancelled_at::text,taxes_included,current_subtotal::text AS subtotal,current_total::text AS total,current_discount::text AS discounts,original_subtotal::text,original_discount::text AS original_discounts,refunded_amount::text AS refunds,shipping_amount::text AS shipping,current_tax::text AS tax,source_name,sales_channel,order_tags AS tags,order_snapshot_id AS snapshot_id,source_metadata_snapshot_id AS source_snapshot_id,updated_at::text,financial_history_version,financial_order_updated_at::text,financial_captured_at::text,financial_history,financial_first_event_date::text,financial_last_event_date::text,${invoiceReporting ? "invoice_reporting" : "NULL::jsonb AS invoice_reporting"} FROM serving.shopify_orders WHERE shop_domain=$1 AND brand_id=$2 AND order_id=ANY($3::text[]) ORDER BY order_id`,
      [SHOP_DOMAIN, BRAND, ids],
    )
  ).rows;
}
/** Mirrors loadEvidence in shopifyChannels.repo without importing its global pool/env loader. */
async function readEvidence(c: Client, ids: string[]): Promise<Evidence[]> {
  const rows = (
    await c.query(
      `WITH titles AS (SELECT order_id,coalesce(jsonb_agg(DISTINCT title ORDER BY title) FILTER (WHERE title IS NOT NULL),'[]'::jsonb) AS names FROM serving.shopify_order_items WHERE shop_domain=$1 AND order_id=ANY($3::text[]) GROUP BY order_id)
    SELECT o.order_id AS "orderId",coalesce(o.order_name,o.order_id) AS "orderNumber",o.order_date::text AS date,i.customer_id AS "customerId",i.entity_id IS NOT NULL AS "identityPresent",coalesce(nullif(c.payload->>'displayName',''),nullif(i.payload->'shippingAddress'->>'name','')) AS "customerName",coalesce(nullif(i.payload->'shippingAddress'->>'company',''),nullif(i.payload->'billingAddress'->>'company','')) AS company,i.payload->'shippingAddress' AS shipping,i.payload->'billingAddress' AS billing,coalesce(c.payload->'tags','[]'::jsonb) AS "customerTags",coalesce(i.payload->'tags','[]'::jsonb) AS "orderTags",coalesce(titles.names,'[]'::jsonb) AS "productTitles",coalesce(o.original_subtotal,o.current_subtotal)::text AS subtotal,coalesce(o.original_discount,o.current_discount,0)::text AS discounts,o.current_subtotal::text AS net,i.source_updated_at::text AS "identityUpdated",o.updated_at::text AS "financialUpdated"
    FROM serving.shopify_orders o LEFT JOIN titles ON titles.order_id=o.order_id LEFT JOIN shopify_identity.order_contacts i ON i.shop_domain=o.shop_domain AND i.entity_id='gid://shopify/Order/'||o.order_id LEFT JOIN shopify_identity.customers c ON c.shop_domain=i.shop_domain AND c.entity_id=i.customer_id WHERE o.shop_domain=$1 AND o.brand_id=$2 AND o.is_test IS NOT TRUE AND o.order_id=ANY($3::text[]) ORDER BY o.order_id`,
      [SHOP_DOMAIN, BRAND, ids],
    )
  ).rows;
  return rows.map((row) => {
    const { subtotal, discounts, net, ...rest } = row;
    return {
      ...rest,
      merchandiseValue:
        subtotal == null
          ? null
          : Math.round((Number(subtotal) + Number(discounts)) * 100) / 100,
      netMerchandise: net == null ? null : Number(net),
    } as Evidence;
  });
}
async function readSnapshot(c: Client, source?: Snapshot): Promise<Snapshot> {
  const meta = await inspect(c);
  const tables = Object.fromEntries(
    TABLES.map((t) => [t, []]),
  ) as unknown as Snapshot["tables"];
  for (const table of TABLES)
    if (meta.schema.tables.includes(table))
      tables[table] = (
        await c.query(
          `SELECT ${COLUMNS[table].map((column) => (["updated_at", "created_at", "resolved_at"].includes(column) ? `${column}::text AS ${column}` : column)).join(",")} FROM app_shopify_channels.${table} WHERE shop_domain=$1 ORDER BY ${table === "accounts" || table === "audit" ? "id" : table === "customer_links" ? "customer_id" : table === "revisions" ? "shop_domain" : "order_id"}`,
          [SHOP_DOMAIN],
        )
      ).rows;
  if (meta.schema.missingRequired.length)
    return {
      ...meta,
      tables,
      orders: [],
      evidence: [],
      customers: [],
      addresses: [],
    };
  const ids = source
    ? source.orders.map((o) => o.id)
    : [
        ...new Set([
          ...(meta.schema.invoiceReporting
            ? (
                await c.query(
                  "SELECT order_id FROM serving.shopify_orders WHERE shop_domain=$1 AND brand_id=$2 AND invoice_reporting IS NOT NULL AND invoice_reporting <> '{}'::jsonb ORDER BY order_id",
                  [SHOP_DOMAIN, BRAND],
                )
              ).rows.map((r) => String(r.order_id))
            : []),
          ...tables.order_overrides.map((r) => String(r.order_id)),
          ...tables.review_resolutions.map((r) => String(r.order_id)),
        ]),
      ].sort();
  const customerIds = (source?.tables ?? tables).customer_links
    .map((r) => String(r.customer_id))
    .sort();
  return {
    ...meta,
    tables,
    orders: await readOrders(c, ids, meta.schema.invoiceReporting),
    evidence: await readEvidence(c, ids),
    customers: (
      await c.query(
        "SELECT entity_id FROM shopify_identity.customers WHERE shop_domain=$1 AND entity_id=ANY($2::text[]) ORDER BY entity_id",
        [SHOP_DOMAIN, customerIds],
      )
    ).rows.map((r) => r.entity_id),
    addresses: (
      await c.query(
        "SELECT customer_id,payload->'shippingAddress' AS shipping,payload->'billingAddress' AS billing FROM shopify_identity.order_contacts WHERE shop_domain=$1 AND customer_id=ANY($2::text[]) ORDER BY entity_id",
        [SHOP_DOMAIN, customerIds],
      )
    ).rows,
  };
}
export function migrationBody(sql: string): string {
  // These two fixed migrations contain only top-level BEGIN/COMMIT wrappers.
  if (
    (sql.match(/^BEGIN;\s*$/gm) ?? []).length !== 1 ||
    (sql.match(/^COMMIT;\s*$/gm) ?? []).length !== 1
  )
    throw new Error("Unexpected migration transaction wrapper.");
  return sql.replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
}
async function writePrivate(path: string, value: unknown) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + "\n");
    await file.sync();
  } finally {
    await file.close();
  }
}
export function assertExpectedPlan(
  expected: string | undefined,
  actual: string,
  blockers: Issue[],
) {
  if (!expected || expected !== actual)
    throw new Error(
      "Expected plan digest does not match; create and review a new dry run.",
    );
  if (blockers.length)
    throw new Error(
      `Promotion blocked by ${blockers.length} validation issues; inspect the private artifact.`,
    );
}
function planFor(
  source: Snapshot,
  target: Snapshot,
  sourceId: string,
  targetId: string,
  migrations: { name: string; sql: string }[],
) {
  const validation = validatePromotion(source, target);
  const body = {
    version: 1,
    shopDomain: SHOP_DOMAIN,
    sourceEndpoint: sourceId,
    targetEndpoint: targetId,
    sourceDigest: digest(source),
    targetDigest: digest(target),
    migrations: migrations.map((m) => ({
      name: m.name,
      digest: digest(m.sql),
    })),
    ...validation,
  };
  return { ...body, planDigest: digest(body) };
}
async function lockTarget(c: Client) {
  const meta = await inspect(c);
  const tables = Object.keys(REQUIRED).concat(
    meta.schema.tables.map(
      (t) => `app_shopify_channels."${t.replaceAll('"', '""')}"`,
    ),
  );
  // SHARE ROW EXCLUSIVE blocks ingestion and application mutations while allowing reads.
  await c.query(`LOCK TABLE ${tables.join(",")} IN SHARE ROW EXCLUSIVE MODE`);
}
async function applyRows(
  c: Client,
  source: Snapshot,
  migrations: { name: string; sql: string }[],
) {
  for (const migration of migrations)
    await c.query(migrationBody(migration.sql));
  await c.query(
    "LOCK TABLE app_shopify_channels.revisions,app_shopify_channels.accounts,app_shopify_channels.customer_links,app_shopify_channels.order_overrides,app_shopify_channels.review_resolutions,app_shopify_channels.audit IN SHARE ROW EXCLUSIVE MODE",
  );
  // 0055 creates exactly one zero revision. All other rows must still be absent.
  for (const table of TABLES.filter((t) => t !== "revisions"))
    if (
      Number(
        (
          await c.query(
            `SELECT count(*)::text AS count FROM app_shopify_channels.${table}`,
          )
        ).rows[0].count,
      )
    )
      throw new Error("Target mapping state appeared during migration.");
  const revision = await c.query(
    "SELECT shop_domain,revision FROM app_shopify_channels.revisions FOR UPDATE",
  );
  if (
    revision.rows.length !== 1 ||
    revision.rows[0].shop_domain !== SHOP_DOMAIN ||
    revision.rows[0].revision !== 0
  )
    throw new Error("Unexpected initial target revision.");
  for (const table of TABLES) {
    if (table === "revisions") {
      const result = await c.query(
        "UPDATE app_shopify_channels.revisions SET revision=$1 WHERE shop_domain=$2 AND revision=0",
        [source.tables.revisions[0].revision, SHOP_DOMAIN],
      );
      if (result.rowCount !== 1)
        throw new Error("Revision copy count mismatch.");
      continue;
    }
    const rows = source.tables[table];
    if (!rows.length) continue;
    const cols = COLUMNS[table].join(",");
    const result = await c.query(
      `INSERT INTO app_shopify_channels.${table} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::app_shopify_channels.${table}, $1::jsonb)`,
      [JSON.stringify(rows)],
    );
    if (result.rowCount !== rows.length)
      throw new Error("Mapping copy count mismatch.");
  }

  // ALTER SEQUENCE RESTART is transactional; setval is not rollback-safe.
  const maxAudit = source.tables.audit.reduce(
    (max, r) => (BigInt(String(r.id)) > max ? BigInt(String(r.id)) : max),
    0n,
  );
  await c.query(
    `ALTER SEQUENCE app_shopify_channels.audit_id_seq RESTART WITH ${maxAudit + 1n}`,
  );
  const reporting = source.orders
    .filter(
      (order) =>
        reportingObject(order) && Object.keys(reportingObject(order)!).length,
    )
    .map((order) => ({
      order_id: order.id,
      invoice_reporting: order.invoice_reporting,
    }));
  const result = await c.query(
    `UPDATE serving.shopify_orders o SET invoice_reporting=p.invoice_reporting
     FROM jsonb_to_recordset($1::jsonb) AS p(order_id text, invoice_reporting jsonb)
     WHERE o.shop_domain=$2 AND o.brand_id=$3 AND o.order_id=p.order_id
       AND (o.invoice_reporting IS NULL OR o.invoice_reporting='{}'::jsonb)`,
    [JSON.stringify(reporting), SHOP_DOMAIN, BRAND],
  );
  if (result.rowCount !== reporting.length)
    throw new Error("Invoice reporting total mismatch.");
}
export async function promote(options: {
  sourceEnv: string;
  targetEnv: string;
  artifact: string;
  apply: boolean;
  expectedPlanDigest?: string;
}) {
  if (
    (await realpath(options.sourceEnv)) === (await realpath(options.targetEnv))
  )
    throw new Error("Source and target env files must differ.");
  const sourceEndpoint = endpointFromEnv(
      await readFile(options.sourceEnv, "utf8"),
      "source",
    ),
    targetEndpoint = endpointFromEnv(
      await readFile(options.targetEnv, "utf8"),
      "target",
    );
  assertDistinctEndpoints(sourceEndpoint, targetEndpoint);
  const migrations = await Promise.all(
    [
      "0055_shopify_channel_mapping.sql",
      "0056_shopify_invoice_reporting.sql",
    ].map(async (name) => ({
      name,
      sql: await readFile(resolve(__dirname, "../migrations", name), "utf8"),
    })),
  );
  for (const migration of migrations) migrationBody(migration.sql);
  const sourceClient = new Client(sourceEndpoint.config),
    targetClient = new Client(targetEndpoint.config);
  let targetTransaction = false,
    sourceTransaction = false;
  let receiptSaved = false;
  try {
    await sourceClient.connect();
    await targetClient.connect();
    await sourceClient.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    sourceTransaction = true;
    await sourceClient.query("SET LOCAL statement_timeout='60s'");
    const source = await readSnapshot(sourceClient);
    await targetClient.query(
      options.apply
        ? "BEGIN ISOLATION LEVEL READ COMMITTED"
        : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    targetTransaction = true;
    await targetClient.query("SET LOCAL statement_timeout='60s'");
    await targetClient.query("SET LOCAL lock_timeout='10s'");
    if (options.apply) {
      await targetClient.query(
        "SELECT pg_advisory_xact_lock(hashtext('initial-shopify-channel-promotion'))",
      );
      await lockTarget(targetClient);
    }
    const target = await readSnapshot(targetClient, source);
    const plan = planFor(
      source,
      target,
      sourceEndpoint.identity,
      targetEndpoint.identity,
      migrations,
    );
    if (!options.apply) {
      await writePrivate(options.artifact, {
        ...plan,
        createdAt: new Date().toISOString(),
        source,
        target,
      });
    } else {
      if ((await stat(options.artifact)).mode & 0o077)
        throw new Error("Plan artifact must be private (mode 0600).");
      const approved = JSON.parse(await readFile(options.artifact, "utf8"));
      assertExpectedPlan(
        options.expectedPlanDigest,
        plan.planDigest,
        plan.blockers,
      );
      if (
        approved.planDigest !== plan.planDigest ||
        digest(approved.source) !== plan.sourceDigest ||
        digest(approved.target) !== plan.targetDigest
      )
        throw new Error(
          "Approved artifact or live snapshot changed; create a new dry run.",
        );
      await writePrivate(`${options.artifact}.backup.json`, {
        version: 1,
        planDigest: plan.planDigest,
        createdAt: new Date().toISOString(),
        targetEndpoint: targetEndpoint.identity,
        targetPrestate: target,
        rollback: {
          shopDomain: SHOP_DOMAIN,
          insertedMappingKeys: Object.fromEntries(
            TABLES.map((t) => [
              t,
              source.tables[t].map((r) =>
                Object.fromEntries(
                  COLUMNS[t]
                    .filter((k) =>
                      ["shop_domain", "id", "customer_id", "order_id"].includes(
                        k,
                      ),
                    )
                    .map((k) => [k, r[k]]),
                ),
              ),
            ]),
          ),
          reporting: target.orders
            .filter((o) =>
              source.orders.some(
                (s) =>
                  s.id === o.id &&
                  reportingObject(s) &&
                  Object.keys(reportingObject(s)!).length,
              ),
            )
            .map((o) => ({
              orderId: o.id,
              before: o.invoice_reporting ?? null,
              promotedDigest: digest(
                source.orders.find((s) => s.id === o.id)!.invoice_reporting,
              ),
            })),
          schemaExisted: target.schema.appSchema,
          invoiceReportingExisted: target.schema.invoiceReporting,
          instructions:
            "If needed, review and reverse only these inserted keys and invoice values after comparing their current values with the promoted source snapshot. Preserve any later edits and all Shopify identity/financial facts. No automatic schema drop.",
        },
      });
      await applyRows(targetClient, source, migrations);
      const actual = await readSnapshot(targetClient, source);
      for (const table of TABLES)
        if (digest(actual.tables[table]) !== digest(source.tables[table]))
          throw new Error("Post-copy mapping validation failed.");
      for (const order of source.orders)
        if (
          reportingObject(order) &&
          Object.keys(reportingObject(order)!).length &&
          digest(
            actual.orders.find((o) => o.id === order.id)?.invoice_reporting,
          ) !== digest(order.invoice_reporting)
        )
          throw new Error("Post-copy reporting validation failed.");
      await sourceClient.query("COMMIT");
      sourceTransaction = false;
      await targetClient.query("COMMIT");
      targetTransaction = false;
      await writePrivate(`${options.artifact}.applied.json`, {
        planDigest: plan.planDigest,
        appliedAt: new Date().toISOString(),
        sourceDigest: plan.sourceDigest,
        appliedTargetDigest: digest(actual),
      })
        .then(() => {
          receiptSaved = true;
        })
        .catch(() => {
          receiptSaved = false;
        });
    }
    if (targetTransaction) {
      await targetClient.query("COMMIT");
      targetTransaction = false;
    }
    if (sourceTransaction) {
      await sourceClient.query("COMMIT");
      sourceTransaction = false;
    }
    return {
      applied: options.apply,
      ...(options.apply ? { receiptSaved } : {}),
      planDigest: plan.planDigest,
      sourceDigest: plan.sourceDigest,
      targetDigest: plan.targetDigest,
      counts: Object.fromEntries(
        TABLES.map((t) => [t, source.tables[t].length]),
      ),
      reportingRows: source.orders.filter(
        (o) => reportingObject(o) && Object.keys(reportingObject(o)!).length,
      ).length,
      blockers: plan.blockers.length,
      blockerCounts: Object.fromEntries(
        [...new Set(plan.blockers.map((b) => b.code))].map((code) => [
          code,
          plan.blockers.filter((b) => b.code === code).length,
        ]),
      ),
      harmlessChangedOrders: plan.harmlessChangedOrders.length,
    };
  } finally {
    if (targetTransaction)
      await targetClient.query("ROLLBACK").catch(() => undefined);
    if (sourceTransaction)
      await sourceClient.query("ROLLBACK").catch(() => undefined);
    await Promise.allSettled([sourceClient.end(), targetClient.end()]);
  }
}
if (require.main === module) {
  const args = process.argv.slice(2),
    allowed = new Set([
      "--source-env",
      "--target-env",
      "--artifact",
      "--apply",
      "--expected-plan-digest",
    ]);
  const value = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")
      ? args[i + 1]
      : undefined;
  };
  const sourceEnv = value("--source-env"),
    targetEnv = value("--target-env"),
    artifact = value("--artifact");
  if (
    !sourceEnv ||
    !targetEnv ||
    !artifact ||
    args.some((arg) => arg.startsWith("--") && !allowed.has(arg))
  ) {
    console.error(
      "Usage: tsx src/scripts/promote_shopify_channel_state.ts --source-env staging.env --target-env .env --artifact /private/plan.json [--apply --expected-plan-digest SHA256]",
    );
    process.exitCode = 1;
  } else
    promote({
      sourceEnv,
      targetEnv,
      artifact,
      apply: args.includes("--apply"),
      expectedPlanDigest: value("--expected-plan-digest"),
    })
      .then((result) => {
        console.log(JSON.stringify(result, null, 2));
        if (result.blockers) process.exitCode = 1;
      })
      .catch((error) => {
        // Database messages can contain row values or connection details. Never print them.
        console.error(
          JSON.stringify({
            error: error.code
              ? `Database or filesystem operation failed (${error.code}).`
              : error.message,
          }),
        );
        process.exitCode = 1;
      });
}
