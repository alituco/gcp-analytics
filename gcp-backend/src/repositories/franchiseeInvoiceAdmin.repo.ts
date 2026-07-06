import type { PoolClient } from "pg";

import { pool } from "../config/db";

const BRAND_KEY = "rusty_taco";
const OPEN_ENDED_RATE_DATE = "9999-12-31";

type Queryable = Pick<PoolClient, "query">;

export type InvoiceRecipientType = "to" | "cc";
export type InvoiceAdminRateKind = "royalty" | "adFund";

export type InvoiceAdminRecipient = {
  id: number;
  email: string;
  recipientName: string | null;
  recipientType: InvoiceRecipientType;
  isActive: boolean;
};

export type InvoiceAdminStoreSummary = {
  storeId: number;
  storeKey: string;
  storeIdNum: number | null;
  displayName: string;
  franchiseeId: number;
  franchiseeName: string | null;
  storeIsActive: boolean;
  comp: boolean;
  inDailySalesChecklist: boolean;
  invoiceGenerationEnabled: boolean;
  invoiceEmailEnabled: boolean;
  missingSalesThreshold: number;
  willGenerateInvoice: boolean;
  willReceiveInvoiceEmails: boolean;
  recipients: InvoiceAdminRecipient[];
  royaltyRate: number | null;
  adFundRate: number | null;
  lastInvoice: {
    invoiceId: number;
    invoiceNumber: string;
    status: string;
    periodStart: string;
    periodEnd: string;
    sentAt: string | null;
    totalAmount: number;
  } | null;
};

export type InvoiceAdminStoreDetail = InvoiceAdminStoreSummary & {
  invoices: InvoiceAdminStoreInvoice[];
  rates: InvoiceAdminRatePeriod[];
  rateAudit: InvoiceAdminRateAuditEntry[];
};

export type InvoiceAdminStoreInvoice = {
  invoiceId: number;
  invoiceNumber: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  dueDate: string | null;
  sentAt: string | null;
  netSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
};

export type InvoiceAdminRatePeriod = {
  rateId: number;
  kind: InvoiceAdminRateKind;
  effectiveStartDate: string;
  effectiveEndDate: string;
  rateBps: number;
  rateDecimal: number;
  isCurrent: boolean;
  lastModifiedAt: string | null;
  lastModifiedByEmail: string | null;
};

export type InvoiceAdminRateAuditEntry = {
  id: number;
  kind: InvoiceAdminRateKind;
  action: "insert" | "update" | "truncate";
  changedAt: string;
  changedByEmail: string | null;
  oldEffectiveStartDate: string | null;
  oldEffectiveEndDate: string | null;
  oldRateBps: number | null;
  newEffectiveStartDate: string | null;
  newEffectiveEndDate: string | null;
  newRateBps: number | null;
};

export type SaveInvoiceStoreConfigInput = {
  storeId: number;
  invoiceGenerationEnabled: boolean;
  invoiceEmailEnabled: boolean;
  missingSalesThreshold: number;
  recipients: Array<{
    email: string;
    recipientName: string | null;
    recipientType: InvoiceRecipientType;
  }>;
  updatedByUserId: number;
};

export type UpsertStoreRatePeriodInput = {
  storeId: number;
  kind: InvoiceAdminRateKind;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  rateBps: number;
  changedByUserId: number;
};

export type UpdateStoreRatePeriodInput = {
  storeId: number;
  kind: InvoiceAdminRateKind;
  rateId: number;
  effectiveStartDate: string;
  effectiveEndDate: string;
  rateBps: number;
  changedByUserId: number;
};

type StoreBaseRow = {
  store_id: string | number;
  store_key: string;
  store_id_num: number | null;
  display_name: string;
  franchisee_id: string | number;
  franchisee_name: string | null;
  store_is_active: boolean;
  comp: boolean;
  invoice_generation_enabled: boolean | null;
  invoice_email_enabled: boolean | null;
  missing_sales_threshold: string | number | null;
  recipients: unknown;
  royalty_rate_bps: number | null;
  ad_fund_rate_bps: number | null;
  last_invoice_id: string | number | null;
  last_invoice_number: string | null;
  last_invoice_status: string | null;
  last_invoice_period_start: string | null;
  last_invoice_period_end: string | null;
  last_invoice_sent_at: Date | string | null;
  last_invoice_total_amount: string | number | null;
};

type StoreIdentityRow = {
  id: string | number;
  store_key: string;
  display_name: string;
  brand_key: string;
  owner_franchisee_id: string | number;
  franchisee_name: string | null;
  is_active: boolean;
  comp: boolean;
};

type DbRateKind = "royalty" | "ad_fund";

type RateTableConfig = {
  tableName: "public.store_royalty_rates" | "public.store_ad_fund_rates";
  columnName: "royalty_rate_bps" | "ad_fund_rate_bps";
  dbKind: DbRateKind;
};

type DbRateRow = {
  id: string | number;
  effective_start_date: string;
  effective_end_date: string | null;
  rate_bps: number;
};

type DbRateFutureRow = {
  effective_start_date: string;
};

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function num(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = num(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateText(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function dateOnlyText(value: Date | string | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function appRateKind(kind: DbRateKind): InvoiceAdminRateKind {
  return kind === "royalty" ? "royalty" : "adFund";
}

function resolveRateTable(kind: InvoiceAdminRateKind): RateTableConfig {
  if (kind === "royalty") {
    return {
      tableName: "public.store_royalty_rates",
      columnName: "royalty_rate_bps",
      dbKind: "royalty",
    };
  }
  return {
    tableName: "public.store_ad_fund_rates",
    columnName: "ad_fund_rate_bps",
    dbKind: "ad_fund",
  };
}

function parseRecipients(raw: unknown): InvoiceAdminRecipient[] {
  if (!Array.isArray(raw)) return [];
  const out: InvoiceAdminRecipient[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = Number(r.id);
    const email = String(r.email ?? "")
      .trim()
      .toLowerCase();
    const recipientType =
      r.recipient_type === "cc" || r.recipientType === "cc" ? "cc" : "to";
    if (!Number.isFinite(id) || !email) continue;
    out.push({
      id,
      email,
      recipientName:
        typeof r.recipient_name === "string"
          ? r.recipient_name
          : typeof r.recipientName === "string"
            ? r.recipientName
            : null,
      recipientType,
      isActive: r.is_active === false || r.isActive === false ? false : true,
    });
  }
  return out;
}

function mapStoreSummary(
  row: StoreBaseRow,
  dailyChecklistStoreIds: Set<number>,
): InvoiceAdminStoreSummary {
  const storeId = Number(row.store_id);
  const storeIdNum =
    typeof row.store_id_num === "number"
      ? row.store_id_num
      : normalizeStoreIdNum(row.store_key);
  const inDailySalesChecklist =
    storeIdNum !== null && dailyChecklistStoreIds.has(storeIdNum);
  const invoiceGenerationEnabled = row.invoice_generation_enabled === true;
  const invoiceEmailEnabled = row.invoice_email_enabled !== false;
  const missingSalesThreshold = nullableNum(row.missing_sales_threshold) ?? 100;
  const recipients = parseRecipients(row.recipients);
  const willGenerateInvoice =
    row.store_is_active && inDailySalesChecklist && invoiceGenerationEnabled;
  return {
    storeId,
    storeKey: row.store_key,
    storeIdNum,
    displayName: row.display_name,
    franchiseeId: Number(row.franchisee_id),
    franchiseeName: row.franchisee_name,
    storeIsActive: row.store_is_active,
    comp: row.comp,
    inDailySalesChecklist,
    invoiceGenerationEnabled,
    invoiceEmailEnabled,
    missingSalesThreshold,
    willGenerateInvoice,
    willReceiveInvoiceEmails:
      willGenerateInvoice &&
      invoiceEmailEnabled &&
      recipients.some((r) => r.isActive),
    recipients,
    royaltyRate:
      row.royalty_rate_bps === null
        ? null
        : Number(row.royalty_rate_bps) / 10000,
    adFundRate:
      row.ad_fund_rate_bps === null
        ? null
        : Number(row.ad_fund_rate_bps) / 10000,
    lastInvoice:
      row.last_invoice_id === null
        ? null
        : {
            invoiceId: Number(row.last_invoice_id),
            invoiceNumber: row.last_invoice_number ?? "",
            status: row.last_invoice_status ?? "",
            periodStart: row.last_invoice_period_start ?? "",
            periodEnd: row.last_invoice_period_end ?? "",
            sentAt: dateText(row.last_invoice_sent_at),
            totalAmount: num(row.last_invoice_total_amount),
          },
  };
}

async function getRustyStoreIdentity(
  storeId: number,
  db: Queryable = pool,
): Promise<StoreIdentityRow | null> {
  const { rows } = await db.query<StoreIdentityRow>(
    `
      SELECT
        s.id,
        s.store_key,
        s.display_name,
        s.brand_key,
        s.owner_franchisee_id,
        f.name AS franchisee_name,
        s.is_active,
        s.comp
      FROM public.stores s
      LEFT JOIN public.franchisees f
        ON f.id = s.owner_franchisee_id
      WHERE s.id = $1
        AND s.brand_key = $2
      LIMIT 1
    `,
    [storeId, BRAND_KEY],
  );
  return rows[0] ?? null;
}

async function selectStoreSummaries(
  dailyChecklistStoreIds: Set<number>,
  storeId?: number,
): Promise<InvoiceAdminStoreSummary[]> {
  const params: unknown[] = [BRAND_KEY];
  const storeFilter = storeId ? "AND s.id = $2" : "";
  if (storeId) params.push(storeId);

  const { rows } = await pool.query<StoreBaseRow>(
    `
      SELECT
        s.id AS store_id,
        s.store_key,
        CASE
          WHEN s.store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
          ELSE NULL
        END AS store_id_num,
        s.display_name,
        s.owner_franchisee_id AS franchisee_id,
        f.name AS franchisee_name,
        s.is_active AS store_is_active,
        s.comp,
        cfg.invoice_email_enabled,
        cfg.invoice_generation_enabled,
        cfg.missing_sales_threshold,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', r.id,
              'email', r.email,
              'recipient_name', r.recipient_name,
              'recipient_type', r.recipient_type,
              'is_active', r.is_active
            )
            ORDER BY lower(r.email)
          ) FILTER (WHERE r.id IS NOT NULL AND r.is_active = true),
          '[]'::jsonb
        ) AS recipients,
        rr.royalty_rate_bps,
        ar.ad_fund_rate_bps,
        last_i.invoice_id AS last_invoice_id,
        last_i.invoice_number AS last_invoice_number,
        last_i.status AS last_invoice_status,
        last_i.invoice_period_start::text AS last_invoice_period_start,
        last_i.invoice_period_end::text AS last_invoice_period_end,
        last_i.sent_at AS last_invoice_sent_at,
        last_i.total_amount AS last_invoice_total_amount
      FROM public.stores s
      LEFT JOIN public.franchisees f
        ON f.id = s.owner_franchisee_id
      LEFT JOIN public.franchisee_invoice_store_settings cfg
        ON cfg.store_id = s.id
      LEFT JOIN public.franchisee_invoice_store_recipients r
        ON r.store_id = s.id
      LEFT JOIN LATERAL (
        SELECT rate.royalty_rate_bps
        FROM public.store_royalty_rates rate
        WHERE rate.brand_key = s.brand_key
          AND rate.store_key = s.store_key
          AND rate.effective_start_date <= CURRENT_DATE
          AND (rate.effective_end_date IS NULL OR rate.effective_end_date >= CURRENT_DATE)
        ORDER BY rate.effective_start_date DESC
        LIMIT 1
      ) rr ON true
      LEFT JOIN LATERAL (
        SELECT rate.ad_fund_rate_bps
        FROM public.store_ad_fund_rates rate
        WHERE rate.brand_key = s.brand_key
          AND rate.store_key = s.store_key
          AND rate.effective_start_date <= CURRENT_DATE
          AND (rate.effective_end_date IS NULL OR rate.effective_end_date >= CURRENT_DATE)
        ORDER BY rate.effective_start_date DESC
        LIMIT 1
      ) ar ON true
      LEFT JOIN LATERAL (
        SELECT
          i.id AS invoice_id,
          i.invoice_number,
          i.status,
          i.invoice_period_start,
          i.invoice_period_end,
          i.sent_at,
          COALESCE(SUM(l.line_amount), 0)::numeric(14,2) AS total_amount
        FROM public.franchisee_invoices i
        LEFT JOIN public.franchisee_invoice_lines l
          ON l.invoice_id = i.id
        WHERE i.brand_key = $1
          AND (
            l.store_id = s.id
            OR (
              (i.metadata->>'storeId') ~ '^[0-9]+$'
              AND (i.metadata->>'storeId')::bigint = s.id
            )
          )
        GROUP BY
          i.id,
          i.invoice_number,
          i.status,
          i.invoice_period_start,
          i.invoice_period_end,
          i.sent_at,
          i.created_at
        ORDER BY COALESCE(i.sent_at, i.finalized_at, i.created_at) DESC
        LIMIT 1
      ) last_i ON true
      WHERE s.brand_key = $1
        ${storeFilter}
      GROUP BY
        s.id,
        s.store_key,
        s.display_name,
        s.owner_franchisee_id,
        f.name,
        s.is_active,
        s.comp,
        cfg.invoice_email_enabled,
        cfg.invoice_generation_enabled,
        cfg.missing_sales_threshold,
        rr.royalty_rate_bps,
        ar.ad_fund_rate_bps,
        last_i.invoice_id,
        last_i.invoice_number,
        last_i.status,
        last_i.invoice_period_start,
        last_i.invoice_period_end,
        last_i.sent_at,
        last_i.total_amount
      ORDER BY
        CASE
          WHEN s.store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
          ELSE 2147483647
        END,
        s.display_name
    `,
    params,
  );

  return rows.map((row) => mapStoreSummary(row, dailyChecklistStoreIds));
}

export async function listFranchiseeInvoiceAdminStores(input: {
  dailyChecklistStoreIds: Set<number>;
}): Promise<InvoiceAdminStoreSummary[]> {
  return selectStoreSummaries(input.dailyChecklistStoreIds);
}

export async function getFranchiseeInvoiceAdminStoreDetail(input: {
  storeId: number;
  dailyChecklistStoreIds: Set<number>;
}): Promise<InvoiceAdminStoreDetail | null> {
  const summaries = await selectStoreSummaries(
    input.dailyChecklistStoreIds,
    input.storeId,
  );
  const summary = summaries[0];
  if (!summary) return null;
  const [invoices, rates, rateAudit] = await Promise.all([
    listStoreInvoices(input.storeId),
    listStoreRates(summary.storeKey),
    listStoreRateAudit(summary.storeKey),
  ]);
  return { ...summary, invoices, rates, rateAudit };
}

async function listStoreInvoices(
  storeId: number,
): Promise<InvoiceAdminStoreInvoice[]> {
  const { rows } = await pool.query<{
    invoice_id: string | number;
    invoice_number: string;
    status: string;
    invoice_period_start: string;
    invoice_period_end: string;
    issue_date: string;
    due_date: string | null;
    sent_at: Date | string | null;
    net_sales_basis: string | number;
    royalty_amount: string | number;
    ad_fund_amount: string | number;
    adjustment_amount: string | number;
    total_amount: string | number;
  }>(
    `
      SELECT
        i.id AS invoice_id,
        i.invoice_number,
        i.status,
        i.invoice_period_start::text,
        i.invoice_period_end::text,
        i.issue_date::text,
        i.due_date::text,
        i.sent_at,
        COALESCE(SUM(l.net_sales_delta) FILTER (
          WHERE l.line_type = 'current_charge'
            AND l.fee_type = 'royalty'
        ), 0)::numeric(14,2) AS net_sales_basis,
        COALESCE(SUM(l.line_amount) FILTER (
          WHERE l.fee_type = 'royalty'
        ), 0)::numeric(14,2) AS royalty_amount,
        COALESCE(SUM(l.line_amount) FILTER (
          WHERE l.fee_type = 'ad_fund'
        ), 0)::numeric(14,2) AS ad_fund_amount,
        COALESCE(SUM(l.line_amount) FILTER (
          WHERE l.line_type IN ('prior_period_adjustment', 'manual_adjustment')
        ), 0)::numeric(14,2) AS adjustment_amount,
        COALESCE(SUM(l.line_amount), 0)::numeric(14,2) AS total_amount
      FROM public.franchisee_invoices i
      LEFT JOIN public.franchisee_invoice_lines l
        ON l.invoice_id = i.id
      WHERE i.brand_key = $2
        AND (
          l.store_id = $1
          OR (
            (i.metadata->>'storeId') ~ '^[0-9]+$'
            AND (i.metadata->>'storeId')::bigint = $1
          )
        )
      GROUP BY
        i.id,
        i.invoice_number,
        i.status,
        i.invoice_period_start,
        i.invoice_period_end,
        i.issue_date,
        i.due_date,
        i.sent_at,
        i.created_at
      ORDER BY COALESCE(i.sent_at, i.finalized_at, i.created_at) DESC
      LIMIT 50
    `,
    [storeId, BRAND_KEY],
  );

  return rows.map((row) => ({
    invoiceId: Number(row.invoice_id),
    invoiceNumber: row.invoice_number,
    status: row.status,
    periodStart: row.invoice_period_start,
    periodEnd: row.invoice_period_end,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    sentAt: dateText(row.sent_at),
    netSalesBasis: num(row.net_sales_basis),
    royaltyAmount: num(row.royalty_amount),
    adFundAmount: num(row.ad_fund_amount),
    adjustmentAmount: num(row.adjustment_amount),
    totalAmount: num(row.total_amount),
  }));
}

async function listStoreRates(
  storeKey: string,
): Promise<InvoiceAdminRatePeriod[]> {
  const { rows } = await pool.query<{
    rate_id: string | number;
    kind: InvoiceAdminRateKind;
    effective_start_date: string;
    effective_end_date: string | null;
    rate_bps: number;
    is_current: boolean;
    last_modified_at: Date | string | null;
    last_modified_by_email: string | null;
  }>(
    `
      SELECT
        r.id AS rate_id,
        'royalty'::text AS kind,
        r.effective_start_date::text,
        r.effective_end_date::text,
        r.royalty_rate_bps AS rate_bps,
        (r.effective_start_date <= CURRENT_DATE AND (r.effective_end_date IS NULL OR r.effective_end_date >= CURRENT_DATE)) AS is_current,
        latest.changed_at AS last_modified_at,
        u.email AS last_modified_by_email
      FROM public.store_royalty_rates r
      LEFT JOIN LATERAL (
        SELECT
          a.changed_at,
          a.changed_by_user_id
        FROM public.store_rate_change_audit a
        WHERE a.brand_key = r.brand_key
          AND a.store_key = r.store_key
          AND a.rate_kind = 'royalty'
          AND a.rate_row_id = r.id
        ORDER BY a.changed_at DESC
        LIMIT 1
      ) latest ON true
      LEFT JOIN public.users u
        ON u.id = latest.changed_by_user_id
      WHERE r.brand_key = $1
        AND r.store_key = $2

      UNION ALL

      SELECT
        r.id AS rate_id,
        'adFund'::text AS kind,
        r.effective_start_date::text,
        r.effective_end_date::text,
        r.ad_fund_rate_bps AS rate_bps,
        (r.effective_start_date <= CURRENT_DATE AND (r.effective_end_date IS NULL OR r.effective_end_date >= CURRENT_DATE)) AS is_current,
        latest.changed_at AS last_modified_at,
        u.email AS last_modified_by_email
      FROM public.store_ad_fund_rates r
      LEFT JOIN LATERAL (
        SELECT
          a.changed_at,
          a.changed_by_user_id
        FROM public.store_rate_change_audit a
        WHERE a.brand_key = r.brand_key
          AND a.store_key = r.store_key
          AND a.rate_kind = 'ad_fund'
          AND a.rate_row_id = r.id
        ORDER BY a.changed_at DESC
        LIMIT 1
      ) latest ON true
      LEFT JOIN public.users u
        ON u.id = latest.changed_by_user_id
      WHERE r.brand_key = $1
        AND r.store_key = $2

      ORDER BY kind, effective_start_date DESC
    `,
    [BRAND_KEY, storeKey],
  );

  return rows.map((row) => ({
    rateId: Number(row.rate_id),
    kind: row.kind,
    effectiveStartDate: dateOnlyText(row.effective_start_date),
    effectiveEndDate: dateOnlyText(row.effective_end_date),
    rateBps: Number(row.rate_bps),
    rateDecimal: Number(row.rate_bps) / 10000,
    isCurrent: row.is_current,
    lastModifiedAt: dateText(row.last_modified_at),
    lastModifiedByEmail: row.last_modified_by_email,
  }));
}

async function listStoreRateAudit(
  storeKey: string,
): Promise<InvoiceAdminRateAuditEntry[]> {
  const { rows } = await pool.query<{
    id: string | number;
    rate_kind: DbRateKind;
    action: "insert" | "update" | "truncate";
    changed_at: Date | string;
    changed_by_email: string | null;
    old_effective_start_date: string | null;
    old_effective_end_date: string | null;
    old_rate_bps: number | null;
    new_effective_start_date: string | null;
    new_effective_end_date: string | null;
    new_rate_bps: number | null;
  }>(
    `
      SELECT
        a.id,
        a.rate_kind,
        a.action,
        a.changed_at,
        u.email AS changed_by_email,
        a.old_effective_start_date::text,
        a.old_effective_end_date::text,
        a.old_rate_bps,
        a.new_effective_start_date::text,
        a.new_effective_end_date::text,
        a.new_rate_bps
      FROM public.store_rate_change_audit a
      LEFT JOIN public.users u
        ON u.id = a.changed_by_user_id
      WHERE a.brand_key = $1
        AND a.store_key = $2
      ORDER BY a.changed_at DESC, a.id DESC
      LIMIT 100
    `,
    [BRAND_KEY, storeKey],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    kind: appRateKind(row.rate_kind),
    action: row.action,
    changedAt: dateText(row.changed_at) ?? "",
    changedByEmail: row.changed_by_email,
    oldEffectiveStartDate: dateOnlyText(row.old_effective_start_date) || null,
    oldEffectiveEndDate: dateOnlyText(row.old_effective_end_date) || null,
    oldRateBps: nullableNum(row.old_rate_bps),
    newEffectiveStartDate: dateOnlyText(row.new_effective_start_date) || null,
    newEffectiveEndDate: dateOnlyText(row.new_effective_end_date) || null,
    newRateBps: nullableNum(row.new_rate_bps),
  }));
}

export async function saveInvoiceStoreConfig(
  input: SaveInvoiceStoreConfigInput,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const store = await getRustyStoreIdentity(input.storeId, client);
    if (!store) {
      throw new Error("store not found");
    }

    await client.query(
      `
        INSERT INTO public.franchisee_invoice_store_settings (
          store_id,
          brand_key,
          franchisee_id,
          invoice_generation_enabled,
          invoice_email_enabled,
          missing_sales_threshold,
          updated_by_user_id,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, now())
        ON CONFLICT (store_id)
        DO UPDATE SET
          brand_key = EXCLUDED.brand_key,
          franchisee_id = EXCLUDED.franchisee_id,
          invoice_generation_enabled = EXCLUDED.invoice_generation_enabled,
          invoice_email_enabled = EXCLUDED.invoice_email_enabled,
          missing_sales_threshold = EXCLUDED.missing_sales_threshold,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
      `,
      [
        input.storeId,
        BRAND_KEY,
        Number(store.owner_franchisee_id),
        input.invoiceGenerationEnabled,
        input.invoiceEmailEnabled,
        input.missingSalesThreshold,
        input.updatedByUserId,
      ],
    );

    await client.query(
      `
        UPDATE public.franchisee_invoice_store_recipients
        SET
          is_active = false,
          updated_by_user_id = $3,
          updated_at = now()
        WHERE store_id = $1
          AND brand_key = $2
          AND is_active = true
      `,
      [input.storeId, BRAND_KEY, input.updatedByUserId],
    );

    for (const recipient of input.recipients) {
      await client.query(
        `
          INSERT INTO public.franchisee_invoice_store_recipients (
            store_id,
            brand_key,
            franchisee_id,
            email,
            recipient_name,
            recipient_type,
            is_active,
            created_by_user_id,
            updated_by_user_id,
            updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, true, $7, $7, now())
        `,
        [
          input.storeId,
          BRAND_KEY,
          Number(store.owner_franchisee_id),
          recipient.email,
          recipient.recipientName,
          recipient.recipientType,
          input.updatedByUserId,
        ],
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function normalizedRateRow(row: DbRateRow): DbRateRow {
  return {
    id: Number(row.id),
    effective_start_date: dateOnlyText(row.effective_start_date),
    effective_end_date: row.effective_end_date
      ? dateOnlyText(row.effective_end_date)
      : null,
    rate_bps: Number(row.rate_bps),
  };
}

async function insertRateAudit(
  db: Queryable,
  input: {
    brandKey: string;
    storeKey: string;
    kind: InvoiceAdminRateKind;
    rateRowId: number;
    action: "insert" | "update" | "truncate";
    oldRow: DbRateRow | null;
    newRow: DbRateRow | null;
    changedByUserId: number;
  },
): Promise<void> {
  const { dbKind } = resolveRateTable(input.kind);
  const oldRow = input.oldRow ? normalizedRateRow(input.oldRow) : null;
  const newRow = input.newRow ? normalizedRateRow(input.newRow) : null;

  await db.query(
    `
      INSERT INTO public.store_rate_change_audit (
        brand_key,
        store_key,
        rate_kind,
        rate_row_id,
        action,
        old_effective_start_date,
        old_effective_end_date,
        old_rate_bps,
        new_effective_start_date,
        new_effective_end_date,
        new_rate_bps,
        changed_by_user_id
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6::date,
        $7::date,
        $8,
        $9::date,
        $10::date,
        $11,
        $12
      )
    `,
    [
      input.brandKey,
      input.storeKey,
      dbKind,
      input.rateRowId,
      input.action,
      oldRow?.effective_start_date ?? null,
      oldRow?.effective_end_date ?? null,
      oldRow?.rate_bps ?? null,
      newRow?.effective_start_date ?? null,
      newRow?.effective_end_date ?? null,
      newRow?.rate_bps ?? null,
      input.changedByUserId,
    ],
  );
}

async function insertRateRow(
  db: Queryable,
  input: {
    brandKey: string;
    storeKey: string;
    kind: InvoiceAdminRateKind;
    effectiveStartDate: string;
    effectiveEndDate: string;
    rateBps: number;
    changedByUserId: number;
  },
): Promise<DbRateRow> {
  const { tableName, columnName } = resolveRateTable(input.kind);
  const { rows } = await db.query<DbRateRow>(
    `
      INSERT INTO ${tableName} (
        brand_key,
        store_key,
        effective_start_date,
        effective_end_date,
        ${columnName},
        created_by_user_id,
        updated_by_user_id,
        updated_at
      )
      VALUES ($1, $2, $3::date, $4::date, $5, $6, $6, now())
      RETURNING
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
    `,
    [
      input.brandKey,
      input.storeKey,
      input.effectiveStartDate,
      input.effectiveEndDate,
      input.rateBps,
      input.changedByUserId,
    ],
  );

  const row = rows[0];
  if (!row) throw new Error("failed to insert rate period");
  return row;
}

async function upsertSingleRatePeriodWithAudit(
  db: Queryable,
  input: {
    brandKey: string;
    storeKey: string;
    kind: InvoiceAdminRateKind;
    effectiveStartDate: string;
    effectiveEndDate: string | null;
    rateBps: number;
    changedByUserId: number;
  },
): Promise<void> {
  if (
    input.effectiveEndDate !== null &&
    input.effectiveStartDate > input.effectiveEndDate
  ) {
    throw new Error("effectiveEndDate must be on or after effectiveStartDate");
  }

  const { tableName, columnName } = resolveRateTable(input.kind);

  const currentResult = await db.query<DbRateRow>(
    `
      SELECT
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
      FROM ${tableName}
      WHERE brand_key = $1
        AND store_key = $2
        AND effective_start_date <= $3::date
        AND (effective_end_date IS NULL OR effective_end_date >= $3::date)
      ORDER BY effective_start_date DESC
      LIMIT 1
      FOR UPDATE
    `,
    [input.brandKey, input.storeKey, input.effectiveStartDate],
  );
  const current = currentResult.rows[0];

  let newEndDate: string;
  if (input.effectiveEndDate !== null) {
    newEndDate = input.effectiveEndDate;
  } else {
    const futureResult = await db.query<DbRateFutureRow>(
      `
        SELECT effective_start_date::text AS effective_start_date
        FROM ${tableName}
        WHERE brand_key = $1
          AND store_key = $2
          AND effective_start_date > $3::date
        ORDER BY effective_start_date ASC
        LIMIT 1
        FOR UPDATE
      `,
      [input.brandKey, input.storeKey, input.effectiveStartDate],
    );
    const future = futureResult.rows[0];
    if (future) {
      const boundedResult = await db.query<{
        effective_end_date: string;
      }>(
        `
          SELECT ($1::date - INTERVAL '1 day')::date::text AS effective_end_date
        `,
        [future.effective_start_date],
      );
      newEndDate =
        boundedResult.rows[0]?.effective_end_date ?? OPEN_ENDED_RATE_DATE;
    } else {
      newEndDate = OPEN_ENDED_RATE_DATE;
    }
  }

  const overlappingResult = await db.query<{ id: string | number }>(
    `
      SELECT id
      FROM ${tableName}
      WHERE brand_key = $1
        AND store_key = $2
        AND ($3::bigint IS NULL OR id <> $3::bigint)
        AND effective_start_date <= $5::date
        AND (effective_end_date IS NULL OR effective_end_date >= $4::date)
      LIMIT 1
      FOR UPDATE
    `,
    [
      input.brandKey,
      input.storeKey,
      current ? Number(current.id) : null,
      input.effectiveStartDate,
      newEndDate,
    ],
  );
  if (overlappingResult.rows[0]) {
    throw new Error(`${input.kind} period overlaps another period`);
  }

  if (
    current &&
    dateOnlyText(current.effective_start_date) === input.effectiveStartDate
  ) {
    if (
      Number(current.rate_bps) === input.rateBps &&
      dateOnlyText(current.effective_end_date) === newEndDate
    ) {
      return;
    }

    const updateResult = await db.query<DbRateRow>(
      `
        UPDATE ${tableName}
        SET
          effective_end_date = $6::date,
          ${columnName} = $4,
          updated_by_user_id = $5,
          updated_at = now()
        WHERE brand_key = $1
          AND store_key = $2
          AND id = $3
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `,
      [
        input.brandKey,
        input.storeKey,
        Number(current.id),
        input.rateBps,
        input.changedByUserId,
        newEndDate,
      ],
    );
    const updated = updateResult.rows[0];
    if (!updated) throw new Error("failed to update rate period");
    await insertRateAudit(db, {
      brandKey: input.brandKey,
      storeKey: input.storeKey,
      kind: input.kind,
      rateRowId: Number(current.id),
      action: "update",
      oldRow: current,
      newRow: updated,
      changedByUserId: input.changedByUserId,
    });
    return;
  }

  if (current) {
    const truncateResult = await db.query<DbRateRow>(
      `
        UPDATE ${tableName}
        SET
          effective_end_date = ($3::date - INTERVAL '1 day')::date,
          updated_by_user_id = $5,
          updated_at = now()
        WHERE brand_key = $1
          AND store_key = $2
          AND id = $4
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `,
      [
        input.brandKey,
        input.storeKey,
        input.effectiveStartDate,
        Number(current.id),
        input.changedByUserId,
      ],
    );
    const truncated = truncateResult.rows[0];
    if (!truncated) throw new Error("failed to close previous rate period");
    await insertRateAudit(db, {
      brandKey: input.brandKey,
      storeKey: input.storeKey,
      kind: input.kind,
      rateRowId: Number(current.id),
      action: "truncate",
      oldRow: current,
      newRow: truncated,
      changedByUserId: input.changedByUserId,
    });
  }

  const inserted = await insertRateRow(db, {
    brandKey: input.brandKey,
    storeKey: input.storeKey,
    kind: input.kind,
    effectiveStartDate: input.effectiveStartDate,
    effectiveEndDate: newEndDate,
    rateBps: input.rateBps,
    changedByUserId: input.changedByUserId,
  });
  await insertRateAudit(db, {
    brandKey: input.brandKey,
    storeKey: input.storeKey,
    kind: input.kind,
    rateRowId: Number(inserted.id),
    action: "insert",
    oldRow: null,
    newRow: inserted,
    changedByUserId: input.changedByUserId,
  });
}

async function updateSingleRatePeriodWithAudit(
  db: Queryable,
  input: {
    brandKey: string;
    storeKey: string;
    kind: InvoiceAdminRateKind;
    rateId: number;
    effectiveStartDate: string;
    effectiveEndDate: string;
    rateBps: number;
    changedByUserId: number;
  },
): Promise<void> {
  if (input.effectiveStartDate > input.effectiveEndDate) {
    throw new Error("effectiveEndDate must be on or after effectiveStartDate");
  }

  const { tableName, columnName } = resolveRateTable(input.kind);

  const currentResult = await db.query<DbRateRow>(
    `
      SELECT
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
      FROM ${tableName}
      WHERE brand_key = $1
        AND store_key = $2
        AND id = $3
      LIMIT 1
      FOR UPDATE
    `,
    [input.brandKey, input.storeKey, input.rateId],
  );
  const current = currentResult.rows[0];
  if (!current) {
    throw new Error("rate period not found");
  }

  if (
    dateOnlyText(current.effective_start_date) === input.effectiveStartDate &&
    dateOnlyText(current.effective_end_date) === input.effectiveEndDate &&
    Number(current.rate_bps) === input.rateBps
  ) {
    return;
  }

  const overlapResult = await db.query<{ id: string | number }>(
    `
      SELECT id
      FROM ${tableName}
      WHERE brand_key = $1
        AND store_key = $2
        AND id <> $3
        AND effective_start_date <= $5::date
        AND (effective_end_date IS NULL OR effective_end_date >= $4::date)
      LIMIT 1
    `,
    [
      input.brandKey,
      input.storeKey,
      input.rateId,
      input.effectiveStartDate,
      input.effectiveEndDate,
    ],
  );
  if (overlapResult.rows[0]) {
    throw new Error(`${input.kind} period overlaps another period`);
  }

  const updateResult = await db.query<DbRateRow>(
    `
      UPDATE ${tableName}
      SET
        effective_start_date = $4::date,
        effective_end_date = $5::date,
        ${columnName} = $6,
        updated_by_user_id = $7,
        updated_at = now()
      WHERE brand_key = $1
        AND store_key = $2
        AND id = $3
      RETURNING
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
    `,
    [
      input.brandKey,
      input.storeKey,
      input.rateId,
      input.effectiveStartDate,
      input.effectiveEndDate,
      input.rateBps,
      input.changedByUserId,
    ],
  );
  const updated = updateResult.rows[0];
  if (!updated) throw new Error("failed to update rate period");

  await insertRateAudit(db, {
    brandKey: input.brandKey,
    storeKey: input.storeKey,
    kind: input.kind,
    rateRowId: input.rateId,
    action: "update",
    oldRow: current,
    newRow: updated,
    changedByUserId: input.changedByUserId,
  });
}

export async function upsertInvoiceAdminStoreRatePeriod(
  input: UpsertStoreRatePeriodInput,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const store = await getRustyStoreIdentity(input.storeId, client);
    if (!store) {
      throw new Error("store not found");
    }

    await upsertSingleRatePeriodWithAudit(client, {
      brandKey: BRAND_KEY,
      storeKey: store.store_key,
      kind: input.kind,
      rateBps: input.rateBps,
      effectiveStartDate: input.effectiveStartDate,
      effectiveEndDate: input.effectiveEndDate,
      changedByUserId: input.changedByUserId,
    });

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateInvoiceAdminStoreRatePeriod(
  input: UpdateStoreRatePeriodInput,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const store = await getRustyStoreIdentity(input.storeId, client);
    if (!store) {
      throw new Error("store not found");
    }

    await updateSingleRatePeriodWithAudit(client, {
      brandKey: BRAND_KEY,
      storeKey: store.store_key,
      kind: input.kind,
      rateId: input.rateId,
      effectiveStartDate: input.effectiveStartDate,
      effectiveEndDate: input.effectiveEndDate,
      rateBps: input.rateBps,
      changedByUserId: input.changedByUserId,
    });

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export {
  BRAND_KEY as FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
  OPEN_ENDED_RATE_DATE,
};
