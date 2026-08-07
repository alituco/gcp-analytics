import { createHash } from "crypto";
import type { PoolClient } from "pg";

import { pool } from "../../config/db";
import { sendSesSmtpEmail } from "../email/sesSmtp.service";
import { sendRustyFailureAlert } from "../rusty/rustyOpsAlert.service";
import { buildAccountingInvoiceCsv } from "./franchiseeInvoiceAccountingExport.service";
import { FranchiseeInvoiceRunError } from "./franchiseeInvoiceRunError";
import { prepareInvoiceSummaryAccountingDelivery } from "./franchiseeInvoiceSummaryAttachment";
import { formatInvoiceRunCreatedAt } from "./franchiseeInvoiceSummaryTime";

export { FranchiseeInvoiceRunError };

const BRAND_KEY = "rusty_taco";
const BRAND_NAME = "Rusty Taco";
const DEFAULT_TIMEZONE = "America/Phoenix";
const DEFAULT_SUBJECT_LABEL = "TEST / INTERNAL REVIEW";
const DEFAULT_MISSING_SALES_THRESHOLD = 100;
const ADJUSTMENT_LOOKBACK_DAYS = 56;
const DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const MIN_SCHEDULER_REFRESH_INTERVAL_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

type Queryable = Pick<PoolClient, "query">;

type InvoiceRecipientType = "to" | "cc";
type InvoiceStatus =
  | "draft"
  | "finalized"
  | "pending_email"
  | "sent"
  | "partially_paid"
  | "paid"
  | "voided"
  | "failed"
  | "missing_email"
  | "missing_rate"
  | "missing_data";

type BillingRunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "canceled";

type StoreRecipient = {
  email: string;
  recipientName: string | null;
  recipientType: InvoiceRecipientType;
};

type InvoiceStore = {
  storeId: number;
  storeKey: string;
  displayName: string;
  franchiseeId: number;
  franchiseeName: string | null;
  invoiceEmailEnabled: boolean;
  missingSalesThreshold: number;
  recipients: StoreRecipient[];
};

type SalesRateRow = {
  sourceSalesId: number;
  businessDate: string;
  transCount: number | null;
  netSales: number;
  grossSales: number;
  tax: number;
  noData: boolean;
  source: string | null;
  scrapedAt: string | null;
  updatedAt: string | null;
  royaltyRateBps: number | null;
  royaltyRateStart: string | null;
  royaltyRateEnd: string | null;
  adFundRateBps: number | null;
  adFundRateStart: string | null;
  adFundRateEnd: string | null;
};

type RenderDayRow = {
  businessDate: string;
  transCount: number | null;
  netSales: number;
  grossSales: number;
  tax: number;
  royaltyRateBps: number;
  adFundRateBps: number;
  royaltyAmount: number;
  adFundAmount: number;
  missingRoyaltyRate: boolean;
  missingAdFundRate: boolean;
};

type PriorPeriodAdjustment = {
  priorInvoiceLineId: number;
  priorInvoiceId: number;
  priorInvoiceNumber: string;
  priorInvoicePeriodStart: string;
  priorInvoicePeriodEnd: string;
  businessDate: string;
  feeType: "royalty" | "ad_fund";
  sourceSalesId: number;
  source: string | null;
  scrapedAt: string | null;
  updatedAt: string | null;
  transCount: number | null;
  previousNetSales: number;
  updatedNetSales: number;
  netSalesDelta: number;
  grossSales: number;
  tax: number;
  previousLineAmount: number;
  correctedLineAmount: number;
  adjustmentAmount: number;
  previousRateBps: number;
  correctedRateBps: number;
  correctedRateStart: string | null;
  correctedRateEnd: string | null;
  rateMissing: boolean;
};

type PreparedInvoice = {
  status: InvoiceStatus;
  invoiceNumber: string;
  store: InvoiceStore;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  netSalesBasis: number;
  grossSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
  html: string;
  text: string;
  subject: string;
  recipients: StoreRecipient[];
  salesRows: SalesRateRow[];
  adjustmentRows: PriorPeriodAdjustment[];
  renderRows: RenderDayRow[];
  warnings: string[];
  reviewReason: string | null;
  metadata: Record<string, unknown>;
};

type CreatedInvoice = {
  invoiceId: number;
  invoiceNumber: string;
  status: InvoiceStatus;
  deliveryIds: number[];
  lineCount: number;
  adjustmentLineCount: number;
  documentId: number | null;
};

export type FranchiseeInvoiceRunSettings = {
  brandKey: string;
  scheduleEnabled: boolean;
  scheduleFrequency: "weekly";
  scheduleDayOfWeek: number;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  recipientOverrideEmail: string | null;
  summaryRecipientEmails: string[];
  subjectLabel: string;
  missingSalesThreshold: number;
  updatedAt: string | null;
};

export type SaveFranchiseeInvoiceRunSettingsInput = {
  scheduleEnabled: boolean;
  scheduleDayOfWeek: number;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  recipientOverrideEmail: string | null;
  summaryRecipientEmails: string[];
  subjectLabel: string;
  missingSalesThreshold: number;
  updatedByUserId: number;
};

export type FranchiseeInvoiceSummary = {
  invoiceId: number;
  invoiceNumber: string;
  status: InvoiceStatus;
  storeId: number | null;
  storeKey: string | null;
  storeName: string | null;
  franchiseeId: number;
  franchiseeName: string | null;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  sentAt: string | null;
  netSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
  balanceDue: number;
  recipients: string[];
  latestDeliveryStatus: string | null;
  warningCount: number;
  reviewReason: string | null;
  createdAt: string;
};

export type FranchiseeInvoiceDetail = FranchiseeInvoiceSummary & {
  dueDate: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  html: string | null;
  lines: Array<{
    lineId: number;
    storeId: number | null;
    storeKey: string | null;
    storeName: string | null;
    businessDate: string | null;
    lineType: string;
    feeType: string;
    description: string | null;
    transCount: number | null;
    netSalesSnapshot: number;
    grossSalesSnapshot: number;
    taxSnapshot: number;
    netSalesDelta: number;
    rateBps: number | null;
    rateEffectiveStartDate: string | null;
    rateEffectiveEndDate: string | null;
    lineAmount: number;
    sourceSalesId: number | null;
    sourceSalesSource: string | null;
    sourceSalesScrapedAt: string | null;
    metadata: Record<string, unknown>;
  }>;
  deliveries: Array<{
    deliveryId: number;
    documentId: number | null;
    status: string;
    recipientEmail: string;
    recipientName: string | null;
    emailSubject: string | null;
    provider: string | null;
    providerMessageId: string | null;
    attemptedAt: string | null;
    sentAt: string | null;
    failedAt: string | null;
    errorText: string | null;
    metadata: Record<string, unknown>;
  }>;
  documents: Array<{
    documentId: number;
    documentType: string;
    versionNo: number;
    storageUri: string;
    byteSize: number | null;
    generatedAt: string;
    metadata: Record<string, unknown>;
  }>;
};

export type FranchiseeInvoiceRunResult = {
  ok: true;
  runId: number;
  triggerType: "manual" | "scheduled";
  asOf: string;
  periodStart: string;
  periodEnd: string;
  counts: {
    storesExamined: number;
    invoicesCreated: number;
    invoicesSent: number;
    skippedExisting: number;
    overriddenExisting: number;
    missingData: number;
    missingEmail: number;
    failed: number;
    pendingEmail: number;
    missingRateWarnings: number;
    invoiceLinesCreated: number;
    adjustmentLinesCreated: number;
    salesRowsExamined: number;
    adjustmentAmount: number;
  };
  invoices: FranchiseeInvoiceSummary[];
};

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

function displayUsDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return value;
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

function assertYmd(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new FranchiseeInvoiceRunError("date must use YYYY-MM-DD", 400);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new FranchiseeInvoiceRunError(
      "date must be a valid calendar date",
      400,
    );
  }
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mondayOfWeek(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const dow = d.getUTCDay();
  const daysSinceMonday = (dow + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return d.toISOString().slice(0, 10);
}

function previousWeekForAsOf(asOf: string): { start: string; end: string } {
  assertYmd(asOf);
  const currentWeekMonday = mondayOfWeek(asOf);
  return {
    start: addDays(currentWeekMonday, -7),
    end: addDays(currentWeekMonday, -1),
  };
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function moneyText(value: number): string {
  return roundMoney(value).toFixed(2);
}

function moneyDisplay(value: number): string {
  const rounded = roundMoney(value);
  const prefix = rounded < 0 ? "-$" : "$";
  const amount = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(rounded));
  return `${prefix}${amount}`;
}

function feeLabel(feeType: "royalty" | "ad_fund"): string {
  return feeType === "royalty" ? "Royalty" : "Ad Fund";
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function invoiceStoreLabel(store: {
  storeKey: string;
  displayName: string;
}): string {
  return `#${store.storeKey} ${store.displayName}`;
}

function normalizeEmail(raw: unknown): string | null {
  const email = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new FranchiseeInvoiceRunError(`invalid email: ${email}`, 400);
  }
  return email;
}

function normalizeEmailList(raw: unknown): string[] {
  const values = Array.isArray(raw)
    ? raw
    : String(raw ?? "")
        .split(/[\s,;]+/)
        .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const email = normalizeEmail(value);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

function validateTimezone(timezone: string): string {
  const value = String(timezone ?? "").trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
  } catch {
    throw new FranchiseeInvoiceRunError(`invalid timezone: ${value}`, 400);
  }
  return value;
}

function normalizeSubjectLabel(raw: unknown): string {
  const value = String(raw ?? "").trim();
  return (value || DEFAULT_SUBJECT_LABEL).slice(0, 120);
}

function normalizeThreshold(raw: unknown): number {
  const threshold = num(raw);
  if (!Number.isFinite(threshold) || threshold < 0) {
    throw new FranchiseeInvoiceRunError(
      "missing sales threshold must be non-negative",
      400,
    );
  }
  return roundMoney(threshold);
}

function asJsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseRecipients(raw: unknown): StoreRecipient[] {
  if (!Array.isArray(raw)) return [];
  const out: StoreRecipient[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const r = asJsonObject(item);
    const email = normalizeEmail(r.email);
    if (!email) continue;
    const recipientType = r.recipient_type === "cc" ? "cc" : "to";
    const key = `${recipientType}:${email}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      email,
      recipientName:
        typeof r.recipient_name === "string"
          ? r.recipient_name
          : typeof r.recipientName === "string"
            ? r.recipientName
            : null,
      recipientType,
    });
  }
  return out;
}

function mapSettings(row: {
  brand_key: string;
  schedule_enabled: boolean;
  schedule_frequency: string;
  schedule_day_of_week: number;
  schedule_time_local: string;
  schedule_timezone: string;
  recipient_override_email: string | null;
  summary_recipient_emails: string[] | null;
  subject_label: string | null;
  missing_sales_threshold: string | number;
  updated_at: Date | string | null;
}): FranchiseeInvoiceRunSettings {
  return {
    brandKey: row.brand_key,
    scheduleEnabled: row.schedule_enabled,
    scheduleFrequency: "weekly",
    scheduleDayOfWeek: Number(row.schedule_day_of_week),
    scheduleTimeLocal: row.schedule_time_local,
    scheduleTimezone: row.schedule_timezone,
    recipientOverrideEmail: row.recipient_override_email,
    summaryRecipientEmails: normalizeEmailList(row.summary_recipient_emails),
    subjectLabel: row.subject_label || DEFAULT_SUBJECT_LABEL,
    missingSalesThreshold: num(row.missing_sales_threshold),
    updatedAt: dateText(row.updated_at),
  };
}

export async function getFranchiseeInvoiceRunSettings(): Promise<FranchiseeInvoiceRunSettings> {
  const { rows } = await pool.query<{
    brand_key: string;
    schedule_enabled: boolean;
    schedule_frequency: string;
    schedule_day_of_week: number;
    schedule_time_local: string;
    schedule_timezone: string;
    recipient_override_email: string | null;
    summary_recipient_emails: string[] | null;
    subject_label: string | null;
    missing_sales_threshold: string | number;
    updated_at: Date | string | null;
  }>(
    `
      SELECT
        brand_key,
        schedule_enabled,
        schedule_frequency,
        schedule_day_of_week,
        schedule_time_local,
        schedule_timezone,
        recipient_override_email,
        summary_recipient_emails,
        subject_label,
        missing_sales_threshold::text AS missing_sales_threshold,
        updated_at
      FROM public.franchisee_invoice_run_settings
      WHERE brand_key = $1
      LIMIT 1
    `,
    [BRAND_KEY],
  );
  const row = rows[0];
  if (!row) {
    throw new FranchiseeInvoiceRunError(
      "invoice run settings are missing; run migration 0011 first",
      500,
    );
  }
  return mapSettings(row);
}

export async function saveFranchiseeInvoiceRunSettings(
  input: SaveFranchiseeInvoiceRunSettingsInput,
): Promise<FranchiseeInvoiceRunSettings> {
  const scheduleDayOfWeek = Math.trunc(Number(input.scheduleDayOfWeek));
  if (
    !Number.isInteger(scheduleDayOfWeek) ||
    scheduleDayOfWeek < 0 ||
    scheduleDayOfWeek > 6
  ) {
    throw new FranchiseeInvoiceRunError(
      "scheduleDayOfWeek must be between 0 and 6",
      400,
    );
  }
  const scheduleTimeLocal = String(input.scheduleTimeLocal ?? "").trim();
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(scheduleTimeLocal)) {
    throw new FranchiseeInvoiceRunError(
      "scheduleTimeLocal must use HH:mm in 24-hour time",
      400,
    );
  }

  const scheduleTimezone = validateTimezone(input.scheduleTimezone);
  const recipientOverrideEmail = normalizeEmail(input.recipientOverrideEmail);
  const summaryRecipientEmails = normalizeEmailList(
    input.summaryRecipientEmails,
  );
  const subjectLabel = normalizeSubjectLabel(input.subjectLabel);
  const missingSalesThreshold = normalizeThreshold(input.missingSalesThreshold);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{
      brand_key: string;
      schedule_enabled: boolean;
      schedule_frequency: string;
      schedule_day_of_week: number;
      schedule_time_local: string;
      schedule_timezone: string;
      recipient_override_email: string | null;
      summary_recipient_emails: string[] | null;
      subject_label: string | null;
      missing_sales_threshold: string | number;
      updated_at: Date | string | null;
    }>(
      `
        INSERT INTO public.franchisee_invoice_run_settings (
          brand_key,
          schedule_enabled,
          schedule_frequency,
          schedule_day_of_week,
          schedule_time_local,
          schedule_timezone,
          recipient_override_email,
          summary_recipient_emails,
          subject_label,
          missing_sales_threshold,
          updated_by_user_id,
          updated_at
        )
        VALUES ($1, $2, 'weekly', $3, $4, $5, $6, $7::text[], $8, $9::numeric, $10, now())
        ON CONFLICT (brand_key)
        DO UPDATE SET
          schedule_enabled = EXCLUDED.schedule_enabled,
          schedule_day_of_week = EXCLUDED.schedule_day_of_week,
          schedule_time_local = EXCLUDED.schedule_time_local,
          schedule_timezone = EXCLUDED.schedule_timezone,
          recipient_override_email = EXCLUDED.recipient_override_email,
          summary_recipient_emails = EXCLUDED.summary_recipient_emails,
          subject_label = EXCLUDED.subject_label,
          missing_sales_threshold = EXCLUDED.missing_sales_threshold,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
        RETURNING
          brand_key,
          schedule_enabled,
          schedule_frequency,
          schedule_day_of_week,
          schedule_time_local,
          schedule_timezone,
          recipient_override_email,
          summary_recipient_emails,
          subject_label,
          missing_sales_threshold::text AS missing_sales_threshold,
          updated_at
      `,
      [
        BRAND_KEY,
        input.scheduleEnabled,
        scheduleDayOfWeek,
        scheduleTimeLocal,
        scheduleTimezone,
        recipientOverrideEmail,
        summaryRecipientEmails,
        subjectLabel,
        missingSalesThreshold,
        input.updatedByUserId,
      ],
    );

    await client.query(
      `
        UPDATE public.franchisee_invoice_store_settings
        SET missing_sales_threshold = $2::numeric,
            updated_by_user_id = $3,
            updated_at = now()
        WHERE brand_key = $1
          AND invoice_generation_enabled = true
      `,
      [BRAND_KEY, missingSalesThreshold, input.updatedByUserId],
    );

    await client.query("COMMIT");
    return mapSettings(rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function mapInvoiceSummary(row: {
  invoice_id: string | number;
  invoice_number: string;
  status: InvoiceStatus;
  store_id: string | number | null;
  store_key: string | null;
  store_name: string | null;
  franchisee_id: string | number;
  franchisee_name: string | null;
  invoice_period_start: string;
  invoice_period_end: string;
  issue_date: string;
  sent_at: Date | string | null;
  net_sales_basis: string | number;
  royalty_amount: string | number;
  ad_fund_amount: string | number;
  adjustment_amount: string | number;
  total_amount: string | number;
  balance_due: string | number;
  recipients: unknown;
  latest_delivery_status: string | null;
  warning_count: string | number | null;
  review_reason: string | null;
  created_at: Date | string;
}): FranchiseeInvoiceSummary {
  const recipients = Array.isArray(row.recipients)
    ? row.recipients.map((value) => String(value ?? "").trim()).filter(Boolean)
    : [];
  return {
    invoiceId: Number(row.invoice_id),
    invoiceNumber: row.invoice_number,
    status: row.status,
    storeId: nullableNum(row.store_id),
    storeKey: row.store_key,
    storeName: row.store_name,
    franchiseeId: Number(row.franchisee_id),
    franchiseeName: row.franchisee_name,
    periodStart: row.invoice_period_start,
    periodEnd: row.invoice_period_end,
    issueDate: row.issue_date,
    sentAt: dateText(row.sent_at),
    netSalesBasis: num(row.net_sales_basis),
    royaltyAmount: num(row.royalty_amount),
    adFundAmount: num(row.ad_fund_amount),
    adjustmentAmount: num(row.adjustment_amount),
    totalAmount: num(row.total_amount),
    balanceDue: num(row.balance_due),
    recipients,
    latestDeliveryStatus: row.latest_delivery_status,
    warningCount: Number(row.warning_count ?? 0),
    reviewReason: row.review_reason,
    createdAt: dateText(row.created_at) ?? "",
  };
}

async function selectInvoiceSummaries(input: {
  limit?: number;
  invoiceId?: number;
}): Promise<FranchiseeInvoiceSummary[]> {
  const params: unknown[] = [BRAND_KEY];
  let whereExtra = "";
  let limitSql = "LIMIT $2";
  if (input.invoiceId) {
    params.push(input.invoiceId);
    whereExtra = "AND i.id = $2";
    limitSql = "";
  } else {
    params.push(Math.max(1, Math.min(input.limit ?? 50, 250)));
  }

  const { rows } = await pool.query<{
    invoice_id: string | number;
    invoice_number: string;
    status: InvoiceStatus;
    store_id: string | number | null;
    store_key: string | null;
    store_name: string | null;
    franchisee_id: string | number;
    franchisee_name: string | null;
    invoice_period_start: string;
    invoice_period_end: string;
    issue_date: string;
    sent_at: Date | string | null;
    net_sales_basis: string | number;
    royalty_amount: string | number;
    ad_fund_amount: string | number;
    adjustment_amount: string | number;
    total_amount: string | number;
    balance_due: string | number;
    recipients: unknown;
    latest_delivery_status: string | null;
    warning_count: string | number | null;
    review_reason: string | null;
    created_at: Date | string;
  }>(
    `
      SELECT
        i.id AS invoice_id,
        i.invoice_number,
        i.status,
        COALESCE(
          CASE
            WHEN (i.metadata->>'storeId') ~ '^[0-9]+$'
              THEN (i.metadata->>'storeId')::bigint
            ELSE NULL
          END,
          line_store.store_id
        ) AS store_id,
        COALESCE(s.store_key, i.metadata->>'storeKey', line_store.store_key_snapshot) AS store_key,
        COALESCE(s.display_name, i.metadata->>'storeName', line_store.store_name_snapshot) AS store_name,
        i.franchisee_id,
        f.name AS franchisee_name,
        i.invoice_period_start::text,
        i.invoice_period_end::text,
        i.issue_date::text,
        i.sent_at,
        i.net_sales_basis,
        i.royalty_amount,
        i.ad_fund_amount,
        i.adjustment_amount,
        i.total_amount,
        i.balance_due,
        COALESCE(delivery.recipients, '[]'::jsonb) AS recipients,
        delivery.latest_delivery_status,
        jsonb_array_length(COALESCE(i.metadata->'warnings', '[]'::jsonb)) AS warning_count,
        i.metadata->>'reviewReason' AS review_reason,
        i.created_at
      FROM public.franchisee_invoices i
      LEFT JOIN public.franchisees f
        ON f.id = i.franchisee_id
      LEFT JOIN LATERAL (
        SELECT
          l.store_id,
          l.store_key_snapshot,
          l.store_name_snapshot
        FROM public.franchisee_invoice_lines l
        WHERE l.invoice_id = i.id
          AND l.store_id IS NOT NULL
        ORDER BY l.id
        LIMIT 1
      ) line_store ON true
      LEFT JOIN public.stores s
        ON s.id = COALESCE(
          CASE
            WHEN (i.metadata->>'storeId') ~ '^[0-9]+$'
              THEN (i.metadata->>'storeId')::bigint
            ELSE NULL
          END,
          line_store.store_id
        )
      LEFT JOIN LATERAL (
        SELECT
          jsonb_agg(DISTINCT d.recipient_email ORDER BY d.recipient_email) AS recipients,
          (array_agg(d.status ORDER BY COALESCE(d.sent_at, d.failed_at, d.attempted_at, d.created_at) DESC, d.id DESC))[1] AS latest_delivery_status
        FROM public.franchisee_invoice_deliveries d
        WHERE d.invoice_id = i.id
      ) delivery ON true
      WHERE i.brand_key = $1
        ${whereExtra}
      ORDER BY COALESCE(i.sent_at, i.finalized_at, i.created_at) DESC, i.id DESC
      ${limitSql}
    `,
    params,
  );

  return rows.map(mapInvoiceSummary);
}

export async function listRecentFranchiseeInvoices(
  limit = 50,
): Promise<FranchiseeInvoiceSummary[]> {
  return selectInvoiceSummaries({ limit });
}

export async function getFranchiseeInvoiceDetail(
  invoiceId: number,
): Promise<FranchiseeInvoiceDetail | null> {
  const summaries = await selectInvoiceSummaries({ invoiceId });
  const summary = summaries[0];
  if (!summary) return null;

  const invoiceResult = await pool.query<{
    due_date: string | null;
    notes: string | null;
    metadata: unknown;
  }>(
    `
      SELECT due_date::text, notes, metadata
      FROM public.franchisee_invoices
      WHERE id = $1
        AND brand_key = $2
      LIMIT 1
    `,
    [invoiceId, BRAND_KEY],
  );
  const invoiceRow = invoiceResult.rows[0];
  if (!invoiceRow) return null;

  const [lineResult, deliveryResult, documentResult] = await Promise.all([
    pool.query<{
      line_id: string | number;
      store_id: string | number | null;
      store_key_snapshot: string | null;
      store_name_snapshot: string | null;
      business_date: string | null;
      line_type: string;
      fee_type: string;
      description: string | null;
      trans_count_snapshot: string | number | null;
      net_sales_snapshot: string | number;
      gross_sales_snapshot: string | number;
      tax_snapshot: string | number;
      net_sales_delta: string | number;
      rate_bps: string | number | null;
      rate_effective_start_date: string | null;
      rate_effective_end_date: string | null;
      line_amount: string | number;
      source_sales_id: string | number | null;
      source_sales_source: string | null;
      source_sales_scraped_at: Date | string | null;
      metadata: unknown;
    }>(
      `
        SELECT
          id AS line_id,
          store_id,
          store_key_snapshot,
          store_name_snapshot,
          business_date::text,
          line_type,
          fee_type,
          description,
          trans_count_snapshot,
          net_sales_snapshot,
          gross_sales_snapshot,
          tax_snapshot,
          net_sales_delta,
          rate_bps,
          rate_effective_start_date::text,
          rate_effective_end_date::text,
          line_amount,
          source_sales_id,
          source_sales_source,
          source_sales_scraped_at,
          metadata
        FROM public.franchisee_invoice_lines
        WHERE invoice_id = $1
        ORDER BY business_date NULLS LAST, fee_type, id
      `,
      [invoiceId],
    ),
    pool.query<{
      delivery_id: string | number;
      document_id: string | number | null;
      status: string;
      recipient_email: string;
      recipient_name: string | null;
      email_subject: string | null;
      provider: string | null;
      provider_message_id: string | null;
      attempted_at: Date | string | null;
      sent_at: Date | string | null;
      failed_at: Date | string | null;
      error_text: string | null;
      metadata: unknown;
    }>(
      `
        SELECT
          id AS delivery_id,
          document_id,
          status,
          recipient_email,
          recipient_name,
          email_subject,
          provider,
          provider_message_id,
          attempted_at,
          sent_at,
          failed_at,
          error_text,
          metadata
        FROM public.franchisee_invoice_deliveries
        WHERE invoice_id = $1
        ORDER BY created_at, id
      `,
      [invoiceId],
    ),
    pool.query<{
      document_id: string | number;
      document_type: string;
      version_no: string | number;
      storage_uri: string;
      byte_size: string | number | null;
      generated_at: Date | string;
      metadata: unknown;
    }>(
      `
        SELECT
          id AS document_id,
          document_type,
          version_no,
          storage_uri,
          byte_size,
          generated_at,
          metadata
        FROM public.franchisee_invoice_documents
        WHERE invoice_id = $1
        ORDER BY document_type, version_no DESC
      `,
      [invoiceId],
    ),
  ]);

  const htmlDocument = documentResult.rows.find(
    (row) => row.document_type === "html",
  );
  const html = htmlDocument
    ? typeof asJsonObject(htmlDocument.metadata).html === "string"
      ? (asJsonObject(htmlDocument.metadata).html as string)
      : null
    : null;

  return {
    ...summary,
    dueDate: invoiceRow.due_date,
    notes: invoiceRow.notes,
    metadata: asJsonObject(invoiceRow.metadata),
    html,
    lines: lineResult.rows.map((row) => ({
      lineId: Number(row.line_id),
      storeId: nullableNum(row.store_id),
      storeKey: row.store_key_snapshot,
      storeName: row.store_name_snapshot,
      businessDate: row.business_date,
      lineType: row.line_type,
      feeType: row.fee_type,
      description: row.description,
      transCount: nullableNum(row.trans_count_snapshot),
      netSalesSnapshot: num(row.net_sales_snapshot),
      grossSalesSnapshot: num(row.gross_sales_snapshot),
      taxSnapshot: num(row.tax_snapshot),
      netSalesDelta: num(row.net_sales_delta),
      rateBps: nullableNum(row.rate_bps),
      rateEffectiveStartDate: row.rate_effective_start_date,
      rateEffectiveEndDate: row.rate_effective_end_date,
      lineAmount: num(row.line_amount),
      sourceSalesId: nullableNum(row.source_sales_id),
      sourceSalesSource: row.source_sales_source,
      sourceSalesScrapedAt: dateText(row.source_sales_scraped_at),
      metadata: asJsonObject(row.metadata),
    })),
    deliveries: deliveryResult.rows.map((row) => ({
      deliveryId: Number(row.delivery_id),
      documentId: nullableNum(row.document_id),
      status: row.status,
      recipientEmail: row.recipient_email,
      recipientName: row.recipient_name,
      emailSubject: row.email_subject,
      provider: row.provider,
      providerMessageId: row.provider_message_id,
      attemptedAt: dateText(row.attempted_at),
      sentAt: dateText(row.sent_at),
      failedAt: dateText(row.failed_at),
      errorText: row.error_text,
      metadata: asJsonObject(row.metadata),
    })),
    documents: documentResult.rows.map((row) => ({
      documentId: Number(row.document_id),
      documentType: row.document_type,
      versionNo: Number(row.version_no),
      storageUri: row.storage_uri,
      byteSize: nullableNum(row.byte_size),
      generatedAt: dateText(row.generated_at) ?? "",
      metadata: asJsonObject(row.metadata),
    })),
  };
}

async function loadEnabledInvoiceStores(
  db: Queryable = pool,
): Promise<InvoiceStore[]> {
  const { rows } = await db.query<{
    store_id: string | number;
    store_key: string;
    display_name: string;
    franchisee_id: string | number;
    franchisee_name: string | null;
    invoice_email_enabled: boolean;
    missing_sales_threshold: string | number | null;
    recipients: unknown;
  }>(
    `
      SELECT
        s.id AS store_id,
        s.store_key,
        s.display_name,
        s.owner_franchisee_id AS franchisee_id,
        f.name AS franchisee_name,
        cfg.invoice_email_enabled,
        cfg.missing_sales_threshold::text AS missing_sales_threshold,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'email', r.email,
              'recipient_name', r.recipient_name,
              'recipient_type', r.recipient_type
            )
            ORDER BY r.recipient_type DESC, lower(r.email)
          ) FILTER (WHERE r.id IS NOT NULL AND r.is_active = true),
          '[]'::jsonb
        ) AS recipients
      FROM public.franchisee_invoice_store_settings cfg
      JOIN public.stores s
        ON s.id = cfg.store_id
       AND s.brand_key = cfg.brand_key
      LEFT JOIN public.franchisees f
        ON f.id = s.owner_franchisee_id
      LEFT JOIN public.franchisee_invoice_store_recipients r
        ON r.store_id = cfg.store_id
       AND r.brand_key = cfg.brand_key
       AND r.is_active = true
      WHERE cfg.brand_key = $1
        AND cfg.invoice_generation_enabled = true
        AND s.is_active = true
      GROUP BY
        s.id,
        s.store_key,
        s.display_name,
        s.owner_franchisee_id,
        f.name,
        cfg.invoice_email_enabled,
        cfg.missing_sales_threshold
      ORDER BY
        CASE
          WHEN s.store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
          ELSE 2147483647
        END,
        s.display_name
    `,
    [BRAND_KEY],
  );

  return rows.map((row) => ({
    storeId: Number(row.store_id),
    storeKey: row.store_key,
    displayName: row.display_name,
    franchiseeId: Number(row.franchisee_id),
    franchiseeName: row.franchisee_name,
    invoiceEmailEnabled: row.invoice_email_enabled,
    missingSalesThreshold:
      nullableNum(row.missing_sales_threshold) ??
      DEFAULT_MISSING_SALES_THRESHOLD,
    recipients: parseRecipients(row.recipients),
  }));
}

async function loadSalesRows(input: {
  storeId: number;
  periodStart: string;
  periodEnd: string;
}): Promise<SalesRateRow[]> {
  const { rows } = await pool.query<{
    source_sales_id: string | number;
    business_date: string;
    trans_count: string | number | null;
    net_sales: string | number;
    gross_sales: string | number;
    tax: string | number;
    no_data: boolean | null;
    source: string | null;
    scraped_at: Date | string | null;
    updated_at: Date | string | null;
    royalty_rate_bps: string | number | null;
    royalty_rate_start: string | null;
    royalty_rate_end: string | null;
    ad_fund_rate_bps: string | number | null;
    ad_fund_rate_start: string | null;
    ad_fund_rate_end: string | null;
  }>(
    `
      SELECT
        p.id AS source_sales_id,
        p.business_date::text,
        p.trans_count,
        p.net_sales,
        p.gross_sales,
        p.tax,
        p.no_data,
        p.source,
        p.scraped_at,
        p.updated_at,
        rr.royalty_rate_bps,
        rr.effective_start_date::text AS royalty_rate_start,
        rr.effective_end_date::text AS royalty_rate_end,
        ar.ad_fund_rate_bps,
        ar.effective_start_date::text AS ad_fund_rate_start,
        ar.effective_end_date::text AS ad_fund_rate_end
      FROM public.plum_daily_store_sales p
      JOIN public.stores s
        ON s.id = p.store_id
       AND s.brand_key = p.brand_key
      LEFT JOIN LATERAL (
        SELECT
          r.royalty_rate_bps,
          r.effective_start_date,
          r.effective_end_date
        FROM public.store_royalty_rates r
        WHERE r.brand_key = p.brand_key
          AND r.store_key = s.store_key
          AND r.effective_start_date <= p.business_date
          AND (r.effective_end_date IS NULL OR r.effective_end_date >= p.business_date)
        ORDER BY r.effective_start_date DESC
        LIMIT 1
      ) rr ON true
      LEFT JOIN LATERAL (
        SELECT
          r.ad_fund_rate_bps,
          r.effective_start_date,
          r.effective_end_date
        FROM public.store_ad_fund_rates r
        WHERE r.brand_key = p.brand_key
          AND r.store_key = s.store_key
          AND r.effective_start_date <= p.business_date
          AND (r.effective_end_date IS NULL OR r.effective_end_date >= p.business_date)
        ORDER BY r.effective_start_date DESC
        LIMIT 1
      ) ar ON true
      WHERE p.brand_key = $1
        AND p.store_id = $2
        AND p.business_date >= $3::date
        AND p.business_date <= $4::date
        AND COALESCE(p.no_data, false) = false
      ORDER BY p.business_date
    `,
    [BRAND_KEY, input.storeId, input.periodStart, input.periodEnd],
  );

  return rows.map((row) => ({
    sourceSalesId: Number(row.source_sales_id),
    businessDate: row.business_date,
    transCount: nullableNum(row.trans_count),
    netSales: Math.max(0, num(row.net_sales)),
    grossSales: Math.max(0, num(row.gross_sales)),
    tax: Math.max(0, num(row.tax)),
    noData: row.no_data === true,
    source: row.source,
    scrapedAt: dateText(row.scraped_at),
    updatedAt: dateText(row.updated_at),
    royaltyRateBps: nullableNum(row.royalty_rate_bps),
    royaltyRateStart: row.royalty_rate_start,
    royaltyRateEnd: row.royalty_rate_end,
    adFundRateBps: nullableNum(row.ad_fund_rate_bps),
    adFundRateStart: row.ad_fund_rate_start,
    adFundRateEnd: row.ad_fund_rate_end,
  }));
}

async function loadPriorPeriodAdjustments(input: {
  storeId: number;
  lookbackStartDate: string;
  currentPeriodStart: string;
}): Promise<PriorPeriodAdjustment[]> {
  const { rows } = await pool.query<{
    prior_invoice_line_id: string | number;
    prior_invoice_id: string | number;
    prior_invoice_number: string;
    prior_invoice_period_start: string;
    prior_invoice_period_end: string;
    business_date: string;
    fee_type: "royalty" | "ad_fund";
    previous_net_sales: string | number;
    previous_rate_bps: string | number | null;
    previous_billed_amount: string | number;
    source_sales_id: string | number;
    source: string | null;
    scraped_at: Date | string | null;
    updated_at: Date | string | null;
    trans_count: string | number | null;
    updated_net_sales: string | number;
    gross_sales: string | number;
    tax: string | number;
    corrected_rate_bps: string | number | null;
    corrected_rate_start: string | null;
    corrected_rate_end: string | null;
  }>(
    `
      WITH eligible_lines AS (
        SELECT
          l.*,
          i.invoice_number,
          i.invoice_period_start,
          i.invoice_period_end,
          i.sent_at,
          i.finalized_at,
          i.created_at AS invoice_created_at
        FROM public.franchisee_invoice_lines l
        JOIN public.franchisee_invoices i
          ON i.id = l.invoice_id
        WHERE l.brand_key = $1
          AND l.store_id = $2
          AND l.business_date >= $3::date
          AND l.business_date < $4::date
          AND l.fee_type IN ('royalty', 'ad_fund')
          AND l.line_type IN ('current_charge', 'prior_period_adjustment')
          AND i.status IN ('finalized', 'sent', 'partially_paid', 'paid')
      ),
      billed AS (
        SELECT
          store_id,
          business_date,
          fee_type,
          COALESCE(SUM(line_amount), 0)::numeric(14,2) AS previous_billed_amount
        FROM eligible_lines
        GROUP BY store_id, business_date, fee_type
      ),
      latest AS (
        SELECT DISTINCT ON (store_id, business_date, fee_type)
          id AS prior_invoice_line_id,
          invoice_id AS prior_invoice_id,
          invoice_number AS prior_invoice_number,
          invoice_period_start::text AS prior_invoice_period_start,
          invoice_period_end::text AS prior_invoice_period_end,
          store_id,
          business_date,
          fee_type,
          net_sales_snapshot AS previous_net_sales,
          rate_bps AS previous_rate_bps
        FROM eligible_lines
        ORDER BY
          store_id,
          business_date,
          fee_type,
          COALESCE(sent_at, finalized_at, invoice_created_at) DESC,
          invoice_id DESC,
          id DESC
      )
      SELECT
        latest.prior_invoice_line_id,
        latest.prior_invoice_id,
        latest.prior_invoice_number,
        latest.prior_invoice_period_start,
        latest.prior_invoice_period_end,
        latest.business_date::text,
        latest.fee_type,
        latest.previous_net_sales,
        latest.previous_rate_bps,
        billed.previous_billed_amount,
        p.id AS source_sales_id,
        p.source,
        p.scraped_at,
        p.updated_at,
        p.trans_count,
        p.net_sales AS updated_net_sales,
        p.gross_sales,
        p.tax,
        CASE
          WHEN latest.fee_type = 'royalty' THEN rr.royalty_rate_bps
          ELSE ar.ad_fund_rate_bps
        END AS corrected_rate_bps,
        CASE
          WHEN latest.fee_type = 'royalty' THEN rr.effective_start_date::text
          ELSE ar.effective_start_date::text
        END AS corrected_rate_start,
        CASE
          WHEN latest.fee_type = 'royalty' THEN rr.effective_end_date::text
          ELSE ar.effective_end_date::text
        END AS corrected_rate_end
      FROM latest
      JOIN billed
        ON billed.store_id = latest.store_id
       AND billed.business_date = latest.business_date
       AND billed.fee_type = latest.fee_type
      JOIN public.plum_daily_store_sales p
        ON p.brand_key = $1
       AND p.store_id = latest.store_id
       AND p.business_date = latest.business_date
       AND COALESCE(p.no_data, false) = false
      JOIN public.stores s
        ON s.id = p.store_id
       AND s.brand_key = p.brand_key
      LEFT JOIN LATERAL (
        SELECT
          r.royalty_rate_bps,
          r.effective_start_date,
          r.effective_end_date
        FROM public.store_royalty_rates r
        WHERE r.brand_key = p.brand_key
          AND r.store_key = s.store_key
          AND r.effective_start_date <= p.business_date
          AND (r.effective_end_date IS NULL OR r.effective_end_date >= p.business_date)
        ORDER BY r.effective_start_date DESC
        LIMIT 1
      ) rr ON true
      LEFT JOIN LATERAL (
        SELECT
          r.ad_fund_rate_bps,
          r.effective_start_date,
          r.effective_end_date
        FROM public.store_ad_fund_rates r
        WHERE r.brand_key = p.brand_key
          AND r.store_key = s.store_key
          AND r.effective_start_date <= p.business_date
          AND (r.effective_end_date IS NULL OR r.effective_end_date >= p.business_date)
        ORDER BY r.effective_start_date DESC
        LIMIT 1
      ) ar ON true
      ORDER BY latest.business_date, latest.fee_type
    `,
    [
      BRAND_KEY,
      input.storeId,
      input.lookbackStartDate,
      input.currentPeriodStart,
    ],
  );

  const adjustments: PriorPeriodAdjustment[] = [];
  for (const row of rows) {
    const correctedRateBps = nullableNum(row.corrected_rate_bps) ?? 0;
    const updatedNetSales = Math.max(0, num(row.updated_net_sales));
    const previousLineAmount = num(row.previous_billed_amount);
    const correctedLineAmount = roundMoney(
      (updatedNetSales * correctedRateBps) / 10000,
    );
    const adjustmentAmount = roundMoney(
      correctedLineAmount - previousLineAmount,
    );
    if (Math.abs(adjustmentAmount) < 0.01) continue;

    const previousNetSales = Math.max(0, num(row.previous_net_sales));
    adjustments.push({
      priorInvoiceLineId: Number(row.prior_invoice_line_id),
      priorInvoiceId: Number(row.prior_invoice_id),
      priorInvoiceNumber: row.prior_invoice_number,
      priorInvoicePeriodStart: row.prior_invoice_period_start,
      priorInvoicePeriodEnd: row.prior_invoice_period_end,
      businessDate: row.business_date,
      feeType: row.fee_type,
      sourceSalesId: Number(row.source_sales_id),
      source: row.source,
      scrapedAt: dateText(row.scraped_at),
      updatedAt: dateText(row.updated_at),
      transCount: nullableNum(row.trans_count),
      previousNetSales,
      updatedNetSales,
      netSalesDelta: roundMoney(updatedNetSales - previousNetSales),
      grossSales: Math.max(0, num(row.gross_sales)),
      tax: Math.max(0, num(row.tax)),
      previousLineAmount,
      correctedLineAmount,
      adjustmentAmount,
      previousRateBps: nullableNum(row.previous_rate_bps) ?? 0,
      correctedRateBps,
      correctedRateStart: row.corrected_rate_start,
      correctedRateEnd: row.corrected_rate_end,
      rateMissing: row.corrected_rate_bps === null,
    });
  }

  return adjustments;
}

async function listExistingInvoicesForStorePeriod(input: {
  storeId: number;
  periodStart: string;
  periodEnd: string;
}): Promise<Array<{ id: number; status: InvoiceStatus }>> {
  const { rows } = await pool.query<{
    id: string | number;
    status: InvoiceStatus;
  }>(
    `
      SELECT i.id, i.status
      FROM public.franchisee_invoices i
      WHERE i.brand_key = $1
        AND i.invoice_period_start = $2::date
        AND i.invoice_period_end = $3::date
        AND i.status <> 'voided'
        AND (
          (
            (i.metadata->>'storeId') ~ '^[0-9]+$'
            AND (i.metadata->>'storeId')::bigint = $4
          )
          OR EXISTS (
            SELECT 1
            FROM public.franchisee_invoice_lines l
            WHERE l.invoice_id = i.id
              AND l.store_id = $4
          )
      )
      ORDER BY i.created_at DESC, i.id DESC
    `,
    [BRAND_KEY, input.periodStart, input.periodEnd, input.storeId],
  );
  return rows.map((row) => ({ id: Number(row.id), status: row.status }));
}

async function voidExistingInvoicesForOverride(input: {
  invoiceIds: number[];
  billingRunId: number;
  requestedByUserId: number | null;
}): Promise<number> {
  if (input.invoiceIds.length === 0) return 0;
  const { rowCount } = await pool.query(
    `
      UPDATE public.franchisee_invoices
      SET status = 'voided',
          voided_at = now(),
          updated_at = now(),
          metadata = metadata || $2::jsonb
      WHERE id = ANY($1::bigint[])
        AND status <> 'voided'
    `,
    [
      input.invoiceIds,
      JSON.stringify({
        voidedByBillingRunId: input.billingRunId,
        voidedByUserId: input.requestedByUserId,
        voidedReason: "manual_override_replacement",
      }),
    ],
  );
  return rowCount ?? 0;
}

function recipientsForInvoice(
  settings: FranchiseeInvoiceRunSettings,
  store: InvoiceStore,
): StoreRecipient[] {
  if (!store.invoiceEmailEnabled) return [];
  if (settings.recipientOverrideEmail) {
    return [
      {
        email: settings.recipientOverrideEmail,
        recipientName: "Internal invoice canary",
        recipientType: "to",
      },
    ];
  }
  return store.recipients;
}

function buildSubject(input: {
  settings: FranchiseeInvoiceRunSettings;
  invoiceNumber: string;
  store: InvoiceStore;
  periodEnd: string;
}): string {
  const label = input.settings.subjectLabel.trim();
  const prefix = label ? `[${label}] ` : "";
  return `${prefix}${BRAND_NAME} Weekly Invoice ${input.invoiceNumber} - #${input.store.storeKey} ${input.store.displayName} - ${displayUsDate(input.periodEnd)}`.slice(
    0,
    200,
  );
}

function renderInvoiceHtml(input: {
  invoiceNumber: string;
  store: InvoiceStore;
  status: InvoiceStatus;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  subjectLabel: string;
  recipients: StoreRecipient[];
  rows: RenderDayRow[];
  adjustmentRows: PriorPeriodAdjustment[];
  netSalesBasis: number;
  grossSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
  warnings: string[];
  reviewReason: string | null;
}): string {
  const currentChargesSubtotal = roundMoney(
    input.royaltyAmount + input.adFundAmount,
  );
  const adjustmentLabel =
    input.adjustmentAmount < 0 ? "Prior-period credit" : "Prior-period update";
  const adjustmentCopy =
    input.adjustmentRows.length === 0
      ? "No updated prior sales were billed on this invoice."
      : `Updated sales/rates from a prior invoice changed. This invoice includes only the net difference across ${input.adjustmentRows.length} line${input.adjustmentRows.length === 1 ? "" : "s"}.`;

  const warningsHtml =
    input.warnings.length === 0
      ? ""
      : `<div style="margin:18px 0;padding:14px 16px;border:1px solid #f59e0b;background:#fffbeb;color:#92400e;border-radius:6px;">
          <strong>Review flags</strong>
          <ul style="margin:8px 0 0 18px;padding:0;">${input.warnings
            .map((warning) => `<li>${escapeHtml(warning)}</li>`)
            .join("")}</ul>
        </div>`;

  const reviewHtml = input.reviewReason
    ? `<div style="margin:18px 0;padding:14px 16px;border:1px solid #ef4444;background:#fef2f2;color:#991b1b;border-radius:6px;">
        <strong>Needs review:</strong> ${escapeHtml(input.reviewReason)}
      </div>`
    : "";

  const labelHtml = input.subjectLabel.trim()
    ? `<div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">${escapeHtml(input.subjectLabel)}</div>`
    : "";
  const storeListText = invoiceStoreLabel(input.store);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(input.invoiceNumber)}</title>
  </head>
  <body style="margin:0;background:#f8fafc;color:#0f172a;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:720px;margin:0 auto;padding:28px;">
      <div style="background:#ffffff;border:1px solid #d8dee9;border-radius:8px;padding:24px;">
      <table style="width:100%;border-collapse:collapse;border-bottom:2px solid #0f172a;">
        <tr>
          <td style="vertical-align:top;padding:0 24px 16px 0;">
            ${labelHtml}
            <h1 style="margin:0;font-size:24px;line-height:1.2;">${BRAND_NAME} Weekly Invoice</h1>
            <div style="margin-top:8px;color:#475569;">#${escapeHtml(input.store.storeKey)} · ${escapeHtml(input.store.displayName)}</div>
            <div style="margin-top:4px;color:#475569;">${escapeHtml(displayUsDate(input.periodStart))} to ${escapeHtml(displayUsDate(input.periodEnd))}</div>
          </td>
          <td style="vertical-align:top;text-align:right;padding:0 0 16px 0;width:250px;white-space:nowrap;">
            <div style="font-size:12px;color:#64748b;">Invoice</div>
            <div style="font-size:16px;font-weight:700;">${escapeHtml(input.invoiceNumber)}</div>
            <div style="margin-top:8px;font-size:12px;color:#64748b;">Issue date</div>
            <div style="font-size:14px;font-weight:700;">${escapeHtml(displayUsDate(input.issueDate))}</div>
          </td>
        </tr>
      </table>

      <div style="margin:22px 0 18px;padding:18px;border:1px solid #d8dee9;background:#f8fafc;border-radius:8px;">
        <div style="font-size:13px;color:#64748b;">Total due</div>
        <div style="font-size:34px;font-weight:700;line-height:1.1;margin-top:4px;">${moneyDisplay(input.totalAmount)}</div>
        <div style="font-size:13px;color:#64748b;margin-top:8px;">
          Franchisee: ${escapeHtml(input.store.franchiseeName ?? "—")}
        </div>
      </div>

      ${reviewHtml}
      ${warningsHtml}

      <table style="width:100%;border-collapse:collapse;margin-top:18px;background:#ffffff;">
        <tbody>
          <tr>
            <td style="padding:12px;border:1px solid #d8dee9;color:#64748b;">Net sales</td>
            <td style="padding:12px;border:1px solid #d8dee9;text-align:right;width:190px;font-weight:700;">${moneyDisplay(input.netSalesBasis)}</td>
          </tr>
          <tr>
            <td style="padding:12px;border:1px solid #d8dee9;color:#64748b;">Royalty</td>
            <td style="padding:12px;border:1px solid #d8dee9;text-align:right;width:190px;">${moneyDisplay(input.royaltyAmount)}</td>
          </tr>
          <tr>
            <td style="padding:12px;border:1px solid #d8dee9;color:#64748b;">Ad fund</td>
            <td style="padding:12px;border:1px solid #d8dee9;text-align:right;width:190px;">${moneyDisplay(input.adFundAmount)}</td>
          </tr>
          <tr>
            <td style="padding:12px;border:1px solid #d8dee9;color:#64748b;">
              ${escapeHtml(adjustmentLabel)}
              <div style="margin-top:4px;font-size:12px;color:#64748b;line-height:1.4;">${escapeHtml(adjustmentCopy)}</div>
            </td>
            <td style="padding:12px;border:1px solid #d8dee9;text-align:right;width:190px;">${moneyDisplay(input.adjustmentAmount)}</td>
          </tr>
          <tr>
            <td style="padding:14px;border:1px solid #d8dee9;font-size:18px;font-weight:700;">Total due</td>
            <td style="padding:14px;border:1px solid #d8dee9;text-align:right;width:190px;font-size:18px;font-weight:700;">${moneyDisplay(input.totalAmount)}</td>
          </tr>
        </tbody>
      </table>

      <div style="margin-top:16px;color:#64748b;font-size:12px;line-height:1.5;">
        Current week charges: ${moneyDisplay(currentChargesSubtotal)}.
        Missing royalty/ad-fund rates are billed at 0% and flagged above.
      </div>
      <div style="margin-top:20px;padding-top:14px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:11px;line-height:1.5;">
        <div style="font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">Stores included</div>
        ${escapeHtml(storeListText)}
      </div>
      </div>
    </div>
  </body>
</html>`;
}

function renderInvoiceText(input: PreparedInvoice): string {
  const warnings =
    input.warnings.length === 0
      ? ""
      : `\nReview flags:\n${input.warnings.map((w) => `- ${w}`).join("\n")}`;
  const review = input.reviewReason
    ? `\nNeeds review: ${input.reviewReason}`
    : "";
  const adjustmentCopy =
    input.adjustmentRows.length === 0
      ? "No updated prior sales were billed on this invoice."
      : `Updated prior sales/rates changed after a prior invoice. This invoice includes only the net difference across ${input.adjustmentRows.length} line${input.adjustmentRows.length === 1 ? "" : "s"}.`;
  return `${BRAND_NAME} weekly invoice ${input.invoiceNumber}
Store: #${input.store.storeKey} ${input.store.displayName}
Period: ${displayUsDate(input.periodStart)} to ${displayUsDate(input.periodEnd)}
Net sales: ${moneyDisplay(input.netSalesBasis)}
Royalty: ${moneyDisplay(input.royaltyAmount)}
Ad fund: ${moneyDisplay(input.adFundAmount)}
Prior-period update: ${moneyDisplay(input.adjustmentAmount)}
${adjustmentCopy}
Total due: ${moneyDisplay(input.totalAmount)}

Stores included: ${invoiceStoreLabel(input.store)}${warnings}${review}`;
}

function prepareInvoice(input: {
  settings: FranchiseeInvoiceRunSettings;
  billingRunId: number;
  store: InvoiceStore;
  periodStart: string;
  periodEnd: string;
  salesRows: SalesRateRow[];
  adjustmentRows: PriorPeriodAdjustment[];
}): PreparedInvoice {
  const issueDate = input.periodEnd;
  const invoiceNumber = `RT-${input.store.storeKey}-${input.periodEnd.replace(
    /-/g,
    "",
  )}-R${input.billingRunId}`;
  const recipients = recipientsForInvoice(input.settings, input.store);
  const netSalesBasis = roundMoney(
    input.salesRows.reduce((sum, row) => sum + row.netSales, 0),
  );
  const grossSalesBasis = roundMoney(
    input.salesRows.reduce((sum, row) => sum + row.grossSales, 0),
  );

  const warnings: string[] = [];
  const missingRoyaltyDates = input.salesRows
    .filter((row) => row.royaltyRateBps === null)
    .map((row) => displayUsDate(row.businessDate));
  const missingAdFundDates = input.salesRows
    .filter((row) => row.adFundRateBps === null)
    .map((row) => displayUsDate(row.businessDate));
  if (missingRoyaltyDates.length > 0) {
    warnings.push(
      `Royalty rate missing for ${missingRoyaltyDates.join(", ")}; billed at 0%.`,
    );
  }
  if (missingAdFundDates.length > 0) {
    warnings.push(
      `Ad fund rate missing for ${missingAdFundDates.join(", ")}; billed at 0%.`,
    );
  }
  const missingAdjustmentRateDates = input.adjustmentRows
    .filter((row) => row.rateMissing)
    .map(
      (row) => `${displayUsDate(row.businessDate)} ${feeLabel(row.feeType)}`,
    );
  if (missingAdjustmentRateDates.length > 0) {
    warnings.push(
      `Prior-period adjustment rate missing for ${missingAdjustmentRateDates.join(", ")}; corrected charge billed at 0%.`,
    );
  }

  let reviewReason: string | null = null;
  let status: InvoiceStatus = "pending_email";
  if (netSalesBasis < input.store.missingSalesThreshold) {
    status = "missing_data";
    reviewReason = `Weekly net sales $${moneyText(netSalesBasis)} are below the configured $${moneyText(input.store.missingSalesThreshold)} threshold.`;
    warnings.push(reviewReason);
  } else if (recipients.length === 0) {
    status = "missing_email";
    reviewReason = input.store.invoiceEmailEnabled
      ? "No active invoice recipients are configured for this store."
      : "Invoice email is disabled for this store.";
    warnings.push(reviewReason);
  }

  const billableAdjustmentRows =
    status === "missing_data" ? [] : input.adjustmentRows;
  const renderRows: RenderDayRow[] = input.salesRows.map((row) => {
    const royaltyRateBps = row.royaltyRateBps ?? 0;
    const adFundRateBps = row.adFundRateBps ?? 0;
    return {
      businessDate: row.businessDate,
      transCount: row.transCount,
      netSales: row.netSales,
      grossSales: row.grossSales,
      tax: row.tax,
      royaltyRateBps,
      adFundRateBps,
      royaltyAmount: roundMoney((row.netSales * royaltyRateBps) / 10000),
      adFundAmount: roundMoney((row.netSales * adFundRateBps) / 10000),
      missingRoyaltyRate: row.royaltyRateBps === null,
      missingAdFundRate: row.adFundRateBps === null,
    };
  });
  const royaltyAmount = roundMoney(
    renderRows.reduce((sum, row) => sum + row.royaltyAmount, 0),
  );
  const adFundAmount = roundMoney(
    renderRows.reduce((sum, row) => sum + row.adFundAmount, 0),
  );
  const adjustmentAmount = roundMoney(
    billableAdjustmentRows.reduce((sum, row) => sum + row.adjustmentAmount, 0),
  );
  const totalAmount = roundMoney(
    royaltyAmount + adFundAmount + adjustmentAmount,
  );
  const subject = buildSubject({
    settings: input.settings,
    invoiceNumber,
    store: input.store,
    periodEnd: input.periodEnd,
  });
  const html = renderInvoiceHtml({
    invoiceNumber,
    store: input.store,
    status,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    issueDate,
    subjectLabel: input.settings.subjectLabel,
    recipients,
    rows: renderRows,
    adjustmentRows: billableAdjustmentRows,
    netSalesBasis,
    grossSalesBasis,
    royaltyAmount,
    adFundAmount,
    adjustmentAmount,
    totalAmount,
    warnings,
    reviewReason,
  });

  const metadata: Record<string, unknown> = {
    storeId: input.store.storeId,
    storeKey: input.store.storeKey,
    storeName: input.store.displayName,
    franchiseeName: input.store.franchiseeName,
    recipientOverrideEmail: input.settings.recipientOverrideEmail,
    subjectLabel: input.settings.subjectLabel,
    canaryRecipientOverride: Boolean(input.settings.recipientOverrideEmail),
    sourceSalesTable: "plum_daily_store_sales",
    missingSalesThreshold: input.store.missingSalesThreshold,
    reviewReason,
    warnings,
    missingRoyaltyRateDates: missingRoyaltyDates,
    missingAdFundRateDates: missingAdFundDates,
    adjustmentLookbackDays: ADJUSTMENT_LOOKBACK_DAYS,
    adjustmentCount: billableAdjustmentRows.length,
    adjustmentAmount,
    adjustments: billableAdjustmentRows.map((row) => ({
      businessDate: row.businessDate,
      feeType: row.feeType,
      priorInvoiceNumber: row.priorInvoiceNumber,
      previousNetSales: row.previousNetSales,
      updatedNetSales: row.updatedNetSales,
      previousLineAmount: row.previousLineAmount,
      correctedLineAmount: row.correctedLineAmount,
      adjustmentAmount: row.adjustmentAmount,
    })),
    generatedBy: "franchisee_invoice_run_service",
  };

  const prepared: PreparedInvoice = {
    status,
    invoiceNumber,
    store: input.store,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    issueDate,
    netSalesBasis,
    grossSalesBasis,
    royaltyAmount,
    adFundAmount,
    adjustmentAmount,
    totalAmount,
    html,
    text: "",
    subject,
    recipients,
    salesRows: input.salesRows,
    adjustmentRows: billableAdjustmentRows,
    renderRows,
    warnings,
    reviewReason,
    metadata,
  };
  prepared.text = renderInvoiceText(prepared);
  return prepared;
}

async function createPreparedInvoice(
  prepared: PreparedInvoice,
  billingRunId: number,
  requestedByUserId: number | null,
): Promise<CreatedInvoice> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const invoiceResult = await client.query<{
      id: string | number;
      invoice_number: string;
      status: InvoiceStatus;
    }>(
      `
        INSERT INTO public.franchisee_invoices (
          brand_key,
          franchisee_id,
          billing_run_id,
          invoice_number,
          invoice_period_start,
          invoice_period_end,
          issue_date,
          status,
          currency_code,
          net_sales_basis,
          gross_sales_basis,
          royalty_amount,
          ad_fund_amount,
          adjustment_amount,
          total_amount,
          balance_due,
          finalized_at,
          notes,
          metadata
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5::date,
          $6::date,
          $7::date,
          $8,
          'USD',
          $9::numeric,
          $10::numeric,
          $11::numeric,
          $12::numeric,
          $13::numeric,
          $14::numeric,
          $14::numeric,
          CASE WHEN $8 IN ('pending_email', 'missing_email', 'missing_data') THEN now() ELSE NULL END,
          $15,
          $16::jsonb
        )
        RETURNING id, invoice_number, status
      `,
      [
        BRAND_KEY,
        prepared.store.franchiseeId,
        billingRunId,
        prepared.invoiceNumber,
        prepared.periodStart,
        prepared.periodEnd,
        prepared.issueDate,
        prepared.status,
        moneyText(prepared.netSalesBasis),
        moneyText(prepared.grossSalesBasis),
        moneyText(prepared.royaltyAmount),
        moneyText(prepared.adFundAmount),
        moneyText(prepared.adjustmentAmount),
        moneyText(prepared.totalAmount),
        prepared.reviewReason,
        JSON.stringify(prepared.metadata),
      ],
    );
    const invoice = invoiceResult.rows[0];
    if (!invoice) throw new Error("failed to create invoice");
    const invoiceId = Number(invoice.id);

    let lineCount = 0;
    let adjustmentLineCount = 0;
    if (prepared.status !== "missing_data") {
      for (const row of prepared.salesRows) {
        const royaltyRateBps = row.royaltyRateBps ?? 0;
        const adFundRateBps = row.adFundRateBps ?? 0;
        const royaltyAmount = roundMoney(
          (row.netSales * royaltyRateBps) / 10000,
        );
        const adFundAmount = roundMoney((row.netSales * adFundRateBps) / 10000);
        const commonParams = [
          invoiceId,
          BRAND_KEY,
          prepared.store.franchiseeId,
          prepared.store.storeId,
          prepared.store.storeKey,
          prepared.store.displayName,
          row.businessDate,
          row.sourceSalesId,
          row.source,
          row.scrapedAt,
          row.updatedAt,
          row.noData,
          row.transCount,
          moneyText(row.netSales),
          moneyText(row.grossSales),
          moneyText(row.tax),
        ];

        await client.query(
          `
            INSERT INTO public.franchisee_invoice_lines (
              invoice_id,
              brand_key,
              franchisee_id,
              store_id,
              store_key_snapshot,
              store_name_snapshot,
              business_date,
              line_type,
              fee_type,
              description,
              source_sales_id,
              source_sales_source,
              source_sales_scraped_at,
              source_sales_updated_at,
              source_sales_no_data,
              trans_count_snapshot,
              net_sales_snapshot,
              gross_sales_snapshot,
              tax_snapshot,
              net_sales_delta,
              rate_bps,
              rate_effective_start_date,
              rate_effective_end_date,
              line_amount,
              metadata
            )
            VALUES (
              $1, $2, $3, $4, $5, $6, $7::date,
              'current_charge',
              'royalty',
              'Weekly royalty charge',
              $8, $9, $10::timestamptz, $11::timestamptz, $12,
              $13, $14::numeric, $15::numeric, $16::numeric,
              $14::numeric,
              $17,
              $18::date,
              $19::date,
              $20::numeric,
              $21::jsonb
            )
          `,
          [
            ...commonParams,
            royaltyRateBps,
            row.royaltyRateStart,
            row.royaltyRateEnd,
            moneyText(royaltyAmount),
            JSON.stringify({
              rateMissing: row.royaltyRateBps === null,
              ratePolicy:
                row.royaltyRateBps === null ? "billed_at_zero" : "db_rate",
            }),
          ],
        );
        lineCount += 1;

        await client.query(
          `
            INSERT INTO public.franchisee_invoice_lines (
              invoice_id,
              brand_key,
              franchisee_id,
              store_id,
              store_key_snapshot,
              store_name_snapshot,
              business_date,
              line_type,
              fee_type,
              description,
              source_sales_id,
              source_sales_source,
              source_sales_scraped_at,
              source_sales_updated_at,
              source_sales_no_data,
              trans_count_snapshot,
              net_sales_snapshot,
              gross_sales_snapshot,
              tax_snapshot,
              net_sales_delta,
              rate_bps,
              rate_effective_start_date,
              rate_effective_end_date,
              line_amount,
              metadata
            )
            VALUES (
              $1, $2, $3, $4, $5, $6, $7::date,
              'current_charge',
              'ad_fund',
              'Weekly advertising fund charge',
              $8, $9, $10::timestamptz, $11::timestamptz, $12,
              $13, $14::numeric, $15::numeric, $16::numeric,
              0,
              $17,
              $18::date,
              $19::date,
              $20::numeric,
              $21::jsonb
            )
          `,
          [
            ...commonParams,
            adFundRateBps,
            row.adFundRateStart,
            row.adFundRateEnd,
            moneyText(adFundAmount),
            JSON.stringify({
              rateMissing: row.adFundRateBps === null,
              ratePolicy:
                row.adFundRateBps === null ? "billed_at_zero" : "db_rate",
            }),
          ],
        );
        lineCount += 1;
      }

      for (const row of prepared.adjustmentRows) {
        await client.query(
          `
            INSERT INTO public.franchisee_invoice_lines (
              invoice_id,
              brand_key,
              franchisee_id,
              store_id,
              store_key_snapshot,
              store_name_snapshot,
              business_date,
              line_type,
              fee_type,
              description,
              source_sales_id,
              source_sales_source,
              source_sales_scraped_at,
              source_sales_updated_at,
              source_sales_no_data,
              trans_count_snapshot,
              net_sales_snapshot,
              gross_sales_snapshot,
              tax_snapshot,
              prior_invoice_line_id,
              prior_net_sales_snapshot,
              prior_line_amount,
              net_sales_delta,
              rate_bps,
              rate_effective_start_date,
              rate_effective_end_date,
              line_amount,
              metadata
            )
            VALUES (
              $1, $2, $3, $4, $5, $6, $7::date,
              'prior_period_adjustment',
              $8,
              $9,
              $10, $11, $12::timestamptz, $13::timestamptz, false,
              $14, $15::numeric, $16::numeric, $17::numeric,
              $18, $19::numeric, $20::numeric, $21::numeric,
              $22,
              $23::date,
              $24::date,
              $25::numeric,
              $26::jsonb
            )
          `,
          [
            invoiceId,
            BRAND_KEY,
            prepared.store.franchiseeId,
            prepared.store.storeId,
            prepared.store.storeKey,
            prepared.store.displayName,
            row.businessDate,
            row.feeType,
            `Prior-period ${feeLabel(row.feeType).toLowerCase()} adjustment for updated sales/rate from ${row.businessDate}`,
            row.sourceSalesId,
            row.source,
            row.scrapedAt,
            row.updatedAt,
            row.transCount,
            moneyText(row.updatedNetSales),
            moneyText(row.grossSales),
            moneyText(row.tax),
            row.priorInvoiceLineId,
            moneyText(row.previousNetSales),
            moneyText(row.previousLineAmount),
            moneyText(row.netSalesDelta),
            row.correctedRateBps,
            row.correctedRateStart,
            row.correctedRateEnd,
            moneyText(row.adjustmentAmount),
            JSON.stringify({
              adjustmentReason: "prior_billed_sales_or_rate_changed",
              priorInvoiceId: row.priorInvoiceId,
              priorInvoiceNumber: row.priorInvoiceNumber,
              priorInvoicePeriodStart: row.priorInvoicePeriodStart,
              priorInvoicePeriodEnd: row.priorInvoicePeriodEnd,
              previousRateBps: row.previousRateBps,
              correctedRateBps: row.correctedRateBps,
              previousLineAmount: row.previousLineAmount,
              correctedLineAmount: row.correctedLineAmount,
              rateMissing: row.rateMissing,
              ratePolicy: row.rateMissing ? "billed_at_zero" : "db_rate",
            }),
          ],
        );
        lineCount += 1;
        adjustmentLineCount += 1;
      }
    }

    const htmlBuffer = Buffer.from(prepared.html, "utf8");
    const documentResult = await client.query<{ id: string | number }>(
      `
        INSERT INTO public.franchisee_invoice_documents (
          invoice_id,
          document_type,
          version_no,
          storage_uri,
          sha256,
          byte_size,
          generated_by_user_id,
          metadata
        )
        VALUES ($1, 'html', 1, $2, $3, $4, $5, $6::jsonb)
        RETURNING id
      `,
      [
        invoiceId,
        `inline:franchisee_invoice_html:${invoiceId}`,
        createHash("sha256").update(htmlBuffer).digest("hex"),
        htmlBuffer.byteLength,
        requestedByUserId,
        JSON.stringify({ html: prepared.html }),
      ],
    );
    const documentId = Number(documentResult.rows[0]?.id ?? 0) || null;

    const deliveryIds: number[] = [];
    if (prepared.status === "pending_email") {
      for (const recipient of prepared.recipients) {
        const deliveryResult = await client.query<{ id: string | number }>(
          `
            INSERT INTO public.franchisee_invoice_deliveries (
              invoice_id,
              document_id,
              channel,
              status,
              recipient_email,
              recipient_name,
              email_subject,
              provider,
              metadata
            )
            VALUES ($1, $2, 'email', 'queued', $3, $4, $5, 'ses_smtp', $6::jsonb)
            RETURNING id
          `,
          [
            invoiceId,
            documentId,
            recipient.email,
            recipient.recipientName,
            prepared.subject,
            JSON.stringify({ recipientType: recipient.recipientType }),
          ],
        );
        deliveryIds.push(Number(deliveryResult.rows[0]?.id));
      }
    }

    await client.query("COMMIT");
    return {
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      status: invoice.status,
      deliveryIds,
      lineCount,
      adjustmentLineCount,
      documentId,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function updateBillingRun(input: {
  runId: number;
  status: BillingRunStatus;
  invoicesCreated: number;
  invoicesSent: number;
  salesRowsExamined: number;
  invoiceLinesCreated: number;
  adjustmentLinesCreated: number;
  errorText?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await pool.query(
    `
      UPDATE public.franchisee_billing_runs
      SET
        status = $2,
        finished_at = CASE WHEN $2 IN ('succeeded', 'partial', 'failed', 'canceled') THEN now() ELSE finished_at END,
        invoices_created = $3,
        invoices_sent = $4,
        sales_rows_examined = $5,
        invoice_lines_created = $6,
        adjustment_lines_created = $7,
        error_text = $8,
        metadata = metadata || $9::jsonb,
        updated_at = now()
      WHERE id = $1
    `,
    [
      input.runId,
      input.status,
      input.invoicesCreated,
      input.invoicesSent,
      input.salesRowsExamined,
      input.invoiceLinesCreated,
      input.adjustmentLinesCreated,
      input.errorText ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
}

async function createBillingRun(input: {
  triggerType: "manual" | "scheduled";
  periodStart: string;
  periodEnd: string;
  lookbackStartDate: string;
  lookbackEndDate: string;
  requestedByUserId: number | null;
  metadata: Record<string, unknown>;
}): Promise<number> {
  const { rows } = await pool.query<{ id: string | number }>(
    `
      INSERT INTO public.franchisee_billing_runs (
        brand_key,
        trigger_type,
        status,
        invoice_period_start,
        invoice_period_end,
        lookback_start_date,
        lookback_end_date,
        requested_by_user_id,
        started_at,
        metadata
      )
      VALUES ($1, $2, 'running', $3::date, $4::date, $5::date, $6::date, $7, now(), $8::jsonb)
      RETURNING id
    `,
    [
      BRAND_KEY,
      input.triggerType,
      input.periodStart,
      input.periodEnd,
      input.lookbackStartDate,
      input.lookbackEndDate,
      input.requestedByUserId,
      JSON.stringify(input.metadata),
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("failed to create billing run");
  return Number(row.id);
}

async function sendPreparedInvoice(input: {
  invoiceId: number;
  deliveryIds: number[];
  recipients: StoreRecipient[];
  subject: string;
  text: string;
  html: string;
  totalAmount: number;
  franchiseeId: number;
}): Promise<boolean> {
  if (input.deliveryIds.length === 0 || input.recipients.length === 0) {
    return false;
  }
  await pool.query(
    `
      UPDATE public.franchisee_invoice_deliveries
      SET status = 'sending',
          attempted_at = now(),
          provider = 'ses_smtp'
      WHERE id = ANY($1::bigint[])
    `,
    [input.deliveryIds],
  );

  try {
    const providerMessageId = await sendSesSmtpEmail({
      recipients: input.recipients.map((recipient) => recipient.email),
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    await pool.query(
      `
        UPDATE public.franchisee_invoice_deliveries
        SET status = 'sent',
            sent_at = now(),
            provider_message_id = $2
        WHERE id = ANY($1::bigint[])
      `,
      [input.deliveryIds, providerMessageId],
    );
    await pool.query(
      `
        UPDATE public.franchisee_invoices
        SET status = 'sent',
            sent_at = now(),
            finalized_at = COALESCE(finalized_at, now()),
            metadata = metadata || $2::jsonb,
            updated_at = now()
        WHERE id = $1
      `,
      [
        input.invoiceId,
        JSON.stringify({
          sentProvider: "ses_smtp",
          sentProviderMessageId: providerMessageId,
        }),
      ],
    );
    if (input.totalAmount !== 0) {
      await pool.query(
        `
          INSERT INTO public.franchisee_account_ledger_entries (
            brand_key,
            franchisee_id,
            invoice_id,
            entry_type,
            occurred_on,
            amount,
            description,
            metadata
          )
          VALUES ($1, $2, $3, 'invoice_posted', CURRENT_DATE, $4::numeric, $5, $6::jsonb)
        `,
        [
          BRAND_KEY,
          input.franchiseeId,
          input.invoiceId,
          moneyText(input.totalAmount),
          "Weekly royalty/ad-fund invoice posted",
          JSON.stringify({ source: "franchisee_invoice_run_service" }),
        ],
      );
    }
    return true;
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "unknown SMTP error";
    await pool.query(
      `
        UPDATE public.franchisee_invoice_deliveries
        SET status = 'failed',
            failed_at = now(),
            error_text = $2
        WHERE id = ANY($1::bigint[])
      `,
      [input.deliveryIds, detail.slice(0, 4000)],
    );
    await pool.query(
      `
        UPDATE public.franchisee_invoices
        SET status = 'failed',
            notes = $2,
            metadata = metadata || $3::jsonb,
            updated_at = now()
        WHERE id = $1
      `,
      [
        input.invoiceId,
        `Email send failed: ${detail}`.slice(0, 4000),
        JSON.stringify({ sendError: detail }),
      ],
    );
    return false;
  }
}

type InvoiceRunSummaryTotals = {
  invoiceCount: number;
  storeCount: number;
  currentNetSales: number;
  currentRoyaltyAmount: number;
  currentAdFundAmount: number;
  currentChargesAmount: number;
  priorRoyaltyAdditionalAmount: number;
  priorAdFundAdditionalAmount: number;
  priorRoyaltyCreditAmount: number;
  priorAdFundCreditAmount: number;
  priorAdditionalAmount: number;
  priorCreditAmount: number;
  netPriorAdjustmentAmount: number;
  totalBilledAmount: number;
};

type InvoiceRunSummaryStore = {
  storeKey: string;
  displayName: string;
};

async function loadInvoiceRunSummaryTotals(
  invoiceIds: number[],
): Promise<InvoiceRunSummaryTotals | null> {
  if (invoiceIds.length === 0) return null;
  const { rows } = await pool.query<{
    invoice_count: string | number;
    store_count: string | number;
    current_net_sales: string | number;
    current_royalty_amount: string | number;
    current_ad_fund_amount: string | number;
    current_charges_amount: string | number;
    prior_royalty_additional_amount: string | number;
    prior_ad_fund_additional_amount: string | number;
    prior_royalty_credit_amount: string | number;
    prior_ad_fund_credit_amount: string | number;
    prior_additional_amount: string | number;
    prior_credit_amount: string | number;
    net_prior_adjustment_amount: string | number;
    total_billed_amount: string | number;
  }>(
    `
      WITH selected_invoices AS (
        SELECT id, total_amount
        FROM public.franchisee_invoices
        WHERE brand_key = $1
          AND id = ANY($2::bigint[])
          AND status = 'sent'
      ),
      line_totals AS (
        SELECT
          COUNT(DISTINCT l.store_id)::int AS store_count,
          COALESCE(SUM(l.net_sales_delta) FILTER (
            WHERE l.line_type = 'current_charge' AND l.fee_type = 'royalty'
          ), 0)::numeric(14,2) AS current_net_sales,
          COALESCE(SUM(l.line_amount) FILTER (
            WHERE l.line_type = 'current_charge' AND l.fee_type = 'royalty'
          ), 0)::numeric(14,2) AS current_royalty_amount,
          COALESCE(SUM(l.line_amount) FILTER (
            WHERE l.line_type = 'current_charge' AND l.fee_type = 'ad_fund'
          ), 0)::numeric(14,2) AS current_ad_fund_amount,
          COALESCE(SUM(GREATEST(l.line_amount, 0)) FILTER (
            WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'royalty'
          ), 0)::numeric(14,2) AS prior_royalty_additional_amount,
          COALESCE(SUM(GREATEST(l.line_amount, 0)) FILTER (
            WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'ad_fund'
          ), 0)::numeric(14,2) AS prior_ad_fund_additional_amount,
          COALESCE(SUM(ABS(LEAST(l.line_amount, 0))) FILTER (
            WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'royalty'
          ), 0)::numeric(14,2) AS prior_royalty_credit_amount,
          COALESCE(SUM(ABS(LEAST(l.line_amount, 0))) FILTER (
            WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'ad_fund'
          ), 0)::numeric(14,2) AS prior_ad_fund_credit_amount,
          COALESCE(SUM(l.line_amount) FILTER (
            WHERE l.line_type = 'prior_period_adjustment'
          ), 0)::numeric(14,2) AS net_prior_adjustment_amount
        FROM selected_invoices i
        JOIN public.franchisee_invoice_lines l
          ON l.invoice_id = i.id
      ),
      invoice_totals AS (
        SELECT
          COUNT(*)::int AS invoice_count,
          COALESCE(SUM(total_amount), 0)::numeric(14,2) AS total_billed_amount
        FROM selected_invoices
      )
      SELECT
        invoice_totals.invoice_count,
        COALESCE(line_totals.store_count, 0)::int AS store_count,
        COALESCE(line_totals.current_net_sales, 0)::numeric(14,2) AS current_net_sales,
        COALESCE(line_totals.current_royalty_amount, 0)::numeric(14,2) AS current_royalty_amount,
        COALESCE(line_totals.current_ad_fund_amount, 0)::numeric(14,2) AS current_ad_fund_amount,
        (
          COALESCE(line_totals.current_royalty_amount, 0)
          + COALESCE(line_totals.current_ad_fund_amount, 0)
        )::numeric(14,2) AS current_charges_amount,
        COALESCE(line_totals.prior_royalty_additional_amount, 0)::numeric(14,2) AS prior_royalty_additional_amount,
        COALESCE(line_totals.prior_ad_fund_additional_amount, 0)::numeric(14,2) AS prior_ad_fund_additional_amount,
        COALESCE(line_totals.prior_royalty_credit_amount, 0)::numeric(14,2) AS prior_royalty_credit_amount,
        COALESCE(line_totals.prior_ad_fund_credit_amount, 0)::numeric(14,2) AS prior_ad_fund_credit_amount,
        (
          COALESCE(line_totals.prior_royalty_additional_amount, 0)
          + COALESCE(line_totals.prior_ad_fund_additional_amount, 0)
        )::numeric(14,2) AS prior_additional_amount,
        (
          COALESCE(line_totals.prior_royalty_credit_amount, 0)
          + COALESCE(line_totals.prior_ad_fund_credit_amount, 0)
        )::numeric(14,2) AS prior_credit_amount,
        COALESCE(line_totals.net_prior_adjustment_amount, 0)::numeric(14,2) AS net_prior_adjustment_amount,
        invoice_totals.total_billed_amount
      FROM invoice_totals
      CROSS JOIN line_totals
    `,
    [BRAND_KEY, invoiceIds],
  );
  const row = rows[0];
  if (!row || num(row.invoice_count) === 0) return null;
  return {
    invoiceCount: Number(row.invoice_count),
    storeCount: Number(row.store_count),
    currentNetSales: num(row.current_net_sales),
    currentRoyaltyAmount: num(row.current_royalty_amount),
    currentAdFundAmount: num(row.current_ad_fund_amount),
    currentChargesAmount: num(row.current_charges_amount),
    priorRoyaltyAdditionalAmount: num(row.prior_royalty_additional_amount),
    priorAdFundAdditionalAmount: num(row.prior_ad_fund_additional_amount),
    priorRoyaltyCreditAmount: num(row.prior_royalty_credit_amount),
    priorAdFundCreditAmount: num(row.prior_ad_fund_credit_amount),
    priorAdditionalAmount: num(row.prior_additional_amount),
    priorCreditAmount: num(row.prior_credit_amount),
    netPriorAdjustmentAmount: num(row.net_prior_adjustment_amount),
    totalBilledAmount: num(row.total_billed_amount),
  };
}

async function loadInvoiceRunSummaryStores(
  invoiceIds: number[],
): Promise<InvoiceRunSummaryStore[]> {
  if (invoiceIds.length === 0) return [];
  const { rows } = await pool.query<{
    store_key: string;
    display_name: string;
  }>(
    `
      SELECT store_key, display_name
      FROM (
        SELECT DISTINCT
          l.store_key_snapshot AS store_key,
          l.store_name_snapshot AS display_name
        FROM public.franchisee_invoices i
        JOIN public.franchisee_invoice_lines l
          ON l.invoice_id = i.id
        WHERE i.brand_key = $1
          AND i.id = ANY($2::bigint[])
          AND i.status = 'sent'
          AND l.store_key_snapshot IS NOT NULL
          AND l.store_name_snapshot IS NOT NULL
      ) stores
      ORDER BY
        CASE
          WHEN store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0')::int
          ELSE 2147483647
        END,
        display_name
    `,
    [BRAND_KEY, invoiceIds],
  );
  return rows.map((row) => ({
    storeKey: row.store_key,
    displayName: row.display_name,
  }));
}

async function loadInvoiceRunCreatedAt(runId: number): Promise<Date | string> {
  const { rows } = await pool.query<{ created_at: Date | string }>(
    `
      SELECT created_at
      FROM public.franchisee_billing_runs
      WHERE brand_key = $1
        AND id = $2
      LIMIT 1
    `,
    [BRAND_KEY, runId],
  );
  const createdAt = rows[0]?.created_at;
  if (!createdAt) {
    throw new Error(`invoice run ${runId} was not found`);
  }
  return createdAt;
}

function renderSummaryRows(rows: Array<[string, number]>): string {
  return rows
    .map(
      ([label, amount]) => `<tr>
        <td style="padding:10px;border:1px solid #d8dee9;color:#475569;">${escapeHtml(label)}</td>
        <td style="padding:10px;border:1px solid #d8dee9;text-align:right;font-weight:700;">${moneyDisplay(amount)}</td>
      </tr>`,
    )
    .join("");
}

async function mergeInvoiceRunMetadata(
  runId: number,
  metadata: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `
      UPDATE public.franchisee_billing_runs
      SET metadata = metadata || $2::jsonb,
          updated_at = now()
      WHERE id = $1
    `,
    [runId, JSON.stringify(metadata)],
  );
}

async function sendInvoiceRunSummaryEmail(input: {
  settings: FranchiseeInvoiceRunSettings;
  runId: number;
  periodStart: string;
  periodEnd: string;
  invoiceIds: number[];
}): Promise<boolean> {
  const recipients = input.settings.summaryRecipientEmails;
  if (recipients.length === 0 || input.invoiceIds.length === 0) return false;
  const totals = await loadInvoiceRunSummaryTotals(input.invoiceIds);
  if (!totals) return false;
  const [stores, runCreatedAt] = await Promise.all([
    loadInvoiceRunSummaryStores(input.invoiceIds),
    loadInvoiceRunCreatedAt(input.runId),
  ]);
  const runCreatedAtDisplay = formatInvoiceRunCreatedAt(runCreatedAt);
  let accountingExport: Awaited<
    ReturnType<typeof buildAccountingInvoiceCsv>
  > | null = null;
  let accountingExportError: string | undefined;
  let accountingDelivery: ReturnType<
    typeof prepareInvoiceSummaryAccountingDelivery
  >;
  try {
    accountingExport = await buildAccountingInvoiceCsv({
      weekEnd: input.periodEnd,
      fund: "both",
      invoiceIds: input.invoiceIds,
    });
    if (
      accountingExport.periodStart !== input.periodStart ||
      accountingExport.periodEnd !== input.periodEnd
    ) {
      throw new Error(
        `accounting export period ${accountingExport.periodStart} to ${accountingExport.periodEnd} does not match invoice summary period ${input.periodStart} to ${input.periodEnd}`,
      );
    }
    accountingDelivery =
      prepareInvoiceSummaryAccountingDelivery(accountingExport);
  } catch (error) {
    accountingExport = null;
    accountingExportError =
      error instanceof Error ? error.message : String(error);
    console.error(
      `[franchisee-invoices] accounting CSV failed run_id=${input.runId}: ${accountingExportError}`,
    );
    accountingDelivery = prepareInvoiceSummaryAccountingDelivery(
      null,
      accountingExportError,
    );
  }
  const accountingExportMetadata = accountingExport
    ? {
        status: accountingDelivery.status,
        filename: accountingExport.filename,
        rowCount: accountingExport.rowCount,
        fund: "both",
        fiscalLabel: accountingExport.fiscalLabel,
        periodStart: accountingExport.periodStart,
        periodEnd: accountingExport.periodEnd,
        scopedInvoiceCount: input.invoiceIds.length,
      }
    : {
        status: accountingDelivery.status,
        error: (accountingDelivery.error ?? "unknown error").slice(0, 1000),
        scopedInvoiceCount: input.invoiceIds.length,
      };
  try {
    await mergeInvoiceRunMetadata(input.runId, {
      summaryEmailAccountingExport: accountingExportMetadata,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(
      `[franchisee-invoices] accounting CSV metadata failed run_id=${input.runId}: ${detail}`,
    );
  }
  if (accountingDelivery.status === "failed") {
    await sendRustyFailureAlert({
      source: "franchisee_invoice_summary_accounting_export",
      summary: "Weekly invoice summary CSV generation failed",
      detail: accountingDelivery.error,
      metadata: {
        runId: input.runId,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
      },
      dedupeKey: `franchisee_invoice_summary_accounting_export:${input.periodEnd}`,
    });
  }
  const storeListText = stores.map(invoiceStoreLabel).join(" · ");
  const storeListHtml =
    stores.length === 0
      ? ""
      : `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:11px;line-height:1.5;word-break:break-word;">
          <div style="font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">Stores included</div>
          ${escapeHtml(storeListText)}
        </div>`;

  const label = input.settings.subjectLabel.trim();
  const prefix = label ? `[${label}] ` : "";
  const subject =
    `${prefix}${BRAND_NAME} Weekly Invoice Summary - ${displayUsDate(input.periodStart)} to ${displayUsDate(input.periodEnd)}`.slice(
      0,
      200,
    );
  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
  <body style="margin:0;background:#f8fafc;color:#0f172a;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:720px;margin:0 auto;padding:28px;">
      <div style="background:#ffffff;border:1px solid #d8dee9;border-radius:8px;padding:24px;">
        <div style="border-bottom:2px solid #0f172a;padding-bottom:16px;">
          ${label ? `<div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">${escapeHtml(label)}</div>` : ""}
          <h1 style="margin:0;font-size:24px;line-height:1.2;">${BRAND_NAME} Weekly Invoice Summary</h1>
          <div style="margin-top:8px;color:#475569;">${escapeHtml(displayUsDate(input.periodStart))} to ${escapeHtml(displayUsDate(input.periodEnd))}</div>
          <div style="margin-top:4px;color:#475569;">Run created ${escapeHtml(runCreatedAtDisplay)} · ${escapeHtml(totals.invoiceCount)} invoices sent · ${escapeHtml(totals.storeCount)} stores</div>
        </div>

        <div style="margin:22px 0 18px;padding:18px;border:1px solid #d8dee9;background:#f8fafc;border-radius:8px;">
          <div style="font-size:13px;color:#64748b;">Total billed</div>
          <div style="font-size:34px;font-weight:700;line-height:1.1;margin-top:4px;">${moneyDisplay(totals.totalBilledAmount)}</div>
        </div>

        <table style="width:100%;border-collapse:collapse;background:#ffffff;">
          <tbody>
            ${renderSummaryRows([
              ["Last week net sales", totals.currentNetSales],
              ["Last week royalty", totals.currentRoyaltyAmount],
              ["Last week ad fund", totals.currentAdFundAmount],
              ["Last week royalty + ad fund", totals.currentChargesAmount],
              ["Prior-period additional charges", totals.priorAdditionalAmount],
              ["Prior-period credits", totals.priorCreditAmount],
              ["Net prior-period adjustment", totals.netPriorAdjustmentAmount],
              ["Total billed", totals.totalBilledAmount],
            ])}
          </tbody>
        </table>

        <div style="margin-top:16px;color:#64748b;font-size:12px;line-height:1.5;">
          Amounts are billed invoice totals, not payment receipts. Prior-period credits are shown as positive credit amounts and are already netted into total billed.
        </div>
        <div style="margin-top:8px;color:#64748b;font-size:12px;line-height:1.5;">
          ${escapeHtml(accountingDelivery.note)}
        </div>
        ${storeListHtml}
      </div>
    </div>
  </body>
</html>`;

  const text = `${BRAND_NAME} weekly invoice summary
Period: ${displayUsDate(input.periodStart)} to ${displayUsDate(input.periodEnd)}
Run created: ${runCreatedAtDisplay}
Invoices sent: ${totals.invoiceCount}
Stores: ${totals.storeCount}
Last week net sales: ${moneyDisplay(totals.currentNetSales)}
Last week royalty: ${moneyDisplay(totals.currentRoyaltyAmount)}
Last week ad fund: ${moneyDisplay(totals.currentAdFundAmount)}
Last week royalty + ad fund: ${moneyDisplay(totals.currentChargesAmount)}
Prior-period additional charges: ${moneyDisplay(totals.priorAdditionalAmount)}
Prior-period credits: ${moneyDisplay(totals.priorCreditAmount)}
Net prior-period adjustment: ${moneyDisplay(totals.netPriorAdjustmentAmount)}
Total billed: ${moneyDisplay(totals.totalBilledAmount)}
${accountingDelivery.note}

Amounts are billed invoice totals, not payment receipts.${
    storeListText ? `\n\nStores included: ${storeListText}` : ""
  }`;

  await sendSesSmtpEmail({
    recipients,
    subject,
    text,
    html,
    attachments: accountingDelivery.attachment
      ? [accountingDelivery.attachment]
      : undefined,
  });
  await mergeInvoiceRunMetadata(input.runId, {
    summaryEmailSentAt: new Date().toISOString(),
    summaryEmailRecipients: recipients,
    summaryEmailTotals: totals,
  });
  return true;
}

export async function generateWeeklyFranchiseeInvoices(input: {
  asOf: string;
  requestedByUserId: number | null;
  triggerType?: "manual" | "scheduled";
  sendEmails?: boolean;
  forceExisting?: boolean;
  storeId?: number | null;
}): Promise<FranchiseeInvoiceRunResult> {
  assertYmd(input.asOf);
  const triggerType = input.triggerType ?? "manual";
  const sendEmails = input.sendEmails !== false;
  const forceExisting = input.forceExisting === true;
  const settings = await getFranchiseeInvoiceRunSettings();
  const period = previousWeekForAsOf(input.asOf);
  const lookbackStartDate = addDays(period.start, -ADJUSTMENT_LOOKBACK_DAYS);
  const allStores = await loadEnabledInvoiceStores();
  const stores = input.storeId
    ? allStores.filter((store) => store.storeId === input.storeId)
    : allStores;
  if (input.storeId && stores.length === 0) {
    throw new FranchiseeInvoiceRunError(
      "store is not enabled for franchisee invoice generation",
      404,
    );
  }
  const runId = await createBillingRun({
    triggerType,
    periodStart: period.start,
    periodEnd: period.end,
    lookbackStartDate,
    lookbackEndDate: period.end,
    requestedByUserId: input.requestedByUserId,
    metadata: {
      asOf: input.asOf,
      sendEmails,
      forceExisting,
      storeId: input.storeId ?? null,
      recipientOverrideEmail: settings.recipientOverrideEmail,
      subjectLabel: settings.subjectLabel,
      scheduleTimezone: settings.scheduleTimezone,
      adjustmentLookbackDays: ADJUSTMENT_LOOKBACK_DAYS,
    },
  });

  let invoicesCreated = 0;
  let invoicesSent = 0;
  let skippedExisting = 0;
  let overriddenExisting = 0;
  let missingData = 0;
  let missingEmail = 0;
  let failed = 0;
  let pendingEmail = 0;
  let missingRateWarnings = 0;
  let invoiceLinesCreated = 0;
  let adjustmentLinesCreated = 0;
  let salesRowsExamined = 0;
  let adjustmentAmount = 0;
  const invoiceIds: number[] = [];
  const failureMessages: string[] = [];

  try {
    for (const store of stores) {
      try {
        const existingInvoices = await listExistingInvoicesForStorePeriod({
          storeId: store.storeId,
          periodStart: period.start,
          periodEnd: period.end,
        });
        if (existingInvoices.length > 0 && !forceExisting) {
          skippedExisting += 1;
          continue;
        }
        const paidExistingInvoice = existingInvoices.find((invoice) =>
          ["partially_paid", "paid"].includes(invoice.status),
        );
        if (paidExistingInvoice) {
          throw new FranchiseeInvoiceRunError(
            `existing invoice ${paidExistingInvoice.id} is ${paidExistingInvoice.status}; paid invoices cannot be overridden`,
            409,
          );
        }
        if (existingInvoices.length > 0) {
          overriddenExisting += await voidExistingInvoicesForOverride({
            invoiceIds: existingInvoices.map((invoice) => invoice.id),
            billingRunId: runId,
            requestedByUserId: input.requestedByUserId,
          });
        }

        const salesRows = await loadSalesRows({
          storeId: store.storeId,
          periodStart: period.start,
          periodEnd: period.end,
        });
        const adjustmentRows = await loadPriorPeriodAdjustments({
          storeId: store.storeId,
          lookbackStartDate,
          currentPeriodStart: period.start,
        });
        salesRowsExamined += salesRows.length;
        const prepared = prepareInvoice({
          settings,
          billingRunId: runId,
          store,
          periodStart: period.start,
          periodEnd: period.end,
          salesRows,
          adjustmentRows,
        });
        if (
          prepared.warnings.some(
            (warning) =>
              warning.includes("Royalty rate missing") ||
              warning.includes("Ad fund rate missing"),
          )
        ) {
          missingRateWarnings += 1;
        }

        const created = await createPreparedInvoice(
          prepared,
          runId,
          input.requestedByUserId,
        );
        invoicesCreated += 1;
        invoiceLinesCreated += created.lineCount;
        adjustmentLinesCreated += created.adjustmentLineCount;
        adjustmentAmount = roundMoney(
          adjustmentAmount + prepared.adjustmentAmount,
        );
        invoiceIds.push(created.invoiceId);

        if (prepared.status === "missing_data") {
          missingData += 1;
          continue;
        }
        if (prepared.status === "missing_email") {
          missingEmail += 1;
          continue;
        }
        if (!sendEmails) {
          pendingEmail += 1;
          continue;
        }

        const sent = await sendPreparedInvoice({
          invoiceId: created.invoiceId,
          deliveryIds: created.deliveryIds,
          recipients: prepared.recipients,
          subject: prepared.subject,
          text: prepared.text,
          html: prepared.html,
          totalAmount: prepared.totalAmount,
          franchiseeId: prepared.store.franchiseeId,
        });
        if (sent) {
          invoicesSent += 1;
        } else {
          failed += 1;
        }
      } catch (error) {
        failed += 1;
        const detail = error instanceof Error ? error.message : String(error);
        failureMessages.push(`#${store.storeKey}: ${detail}`);
      }
    }

    const finalStatus: BillingRunStatus =
      failed > 0 ||
      missingData > 0 ||
      missingEmail > 0 ||
      pendingEmail > 0 ||
      skippedExisting > 0
        ? "partial"
        : "succeeded";
    await updateBillingRun({
      runId,
      status: finalStatus,
      invoicesCreated,
      invoicesSent,
      salesRowsExamined,
      invoiceLinesCreated,
      adjustmentLinesCreated,
      errorText: failureMessages.length > 0 ? failureMessages.join("\n") : null,
      metadata: {
        skippedExisting,
        overriddenExisting,
        missingData,
        missingEmail,
        failed,
        pendingEmail,
        missingRateWarnings,
        adjustmentLinesCreated,
        adjustmentAmount,
        forceExisting,
      },
    });

    const invoices =
      invoiceIds.length === 0
        ? []
        : (
            await Promise.all(
              invoiceIds.map((invoiceId) =>
                selectInvoiceSummaries({ invoiceId }).then((rows) => rows[0]),
              ),
            )
          ).filter((row): row is FranchiseeInvoiceSummary => Boolean(row));

    if (sendEmails && !input.storeId && invoiceIds.length > 0) {
      try {
        await sendInvoiceRunSummaryEmail({
          settings,
          runId,
          periodStart: period.start,
          periodEnd: period.end,
          invoiceIds,
        });
      } catch (summaryError) {
        const detail =
          summaryError instanceof Error
            ? summaryError.message
            : String(summaryError);
        console.error(
          `[franchisee-invoices] summary email failed run_id=${runId}: ${detail}`,
        );
        await pool.query(
          `
            UPDATE public.franchisee_billing_runs
            SET metadata = metadata || $2::jsonb,
                updated_at = now()
            WHERE id = $1
          `,
          [runId, JSON.stringify({ summaryEmailError: detail.slice(0, 1000) })],
        );
      }
    }

    return {
      ok: true,
      runId,
      triggerType,
      asOf: input.asOf,
      periodStart: period.start,
      periodEnd: period.end,
      counts: {
        storesExamined: stores.length,
        invoicesCreated,
        invoicesSent,
        skippedExisting,
        overriddenExisting,
        missingData,
        missingEmail,
        failed,
        pendingEmail,
        missingRateWarnings,
        invoiceLinesCreated,
        adjustmentLinesCreated,
        salesRowsExamined,
        adjustmentAmount,
      },
      invoices,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await updateBillingRun({
      runId,
      status: "failed",
      invoicesCreated,
      invoicesSent,
      salesRowsExamined,
      invoiceLinesCreated,
      adjustmentLinesCreated,
      errorText: detail.slice(0, 4000),
      metadata: {
        skippedExisting,
        overriddenExisting,
        missingData,
        missingEmail,
        failed,
        pendingEmail,
        missingRateWarnings,
        adjustmentLinesCreated,
        adjustmentAmount,
        forceExisting,
      },
    });
    throw error;
  }
}

function weekdayLabelToNumber(weekday: string): number | null {
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[weekday] ?? null;
}

function getNowPartsInTimezone(
  now: Date,
  timezone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const parts = formatter.formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";

  const weekday = weekdayLabelToNumber(pick("weekday"));
  if (weekday == null) {
    throw new Error(`unsupported weekday token for timezone ${timezone}`);
  }

  return {
    year: Number.parseInt(pick("year"), 10),
    month: Number.parseInt(pick("month"), 10),
    day: Number.parseInt(pick("day"), 10),
    hour: Number.parseInt(pick("hour"), 10),
    minute: Number.parseInt(pick("minute"), 10),
    weekday,
  };
}

function formatYmd(parts: {
  year: number;
  month: number;
  day: number;
}): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")}`;
}

function parseHhmm(value: string): { hour: number; minute: number } | null {
  const match = value.match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function minutesUntilNextWeeklyRun(
  settings: FranchiseeInvoiceRunSettings,
  nowParts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    weekday: number;
  },
  includeCurrentMinute = true,
): number | null {
  const scheduleTime = parseHhmm(settings.scheduleTimeLocal);
  if (!scheduleTime) return null;
  const nowMinuteOfDay = nowParts.hour * 60 + nowParts.minute;
  const targetMinuteOfDay = scheduleTime.hour * 60 + scheduleTime.minute;
  const start = new Date(
    Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day),
  );

  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + dayOffset);
    if (d.getUTCDay() !== settings.scheduleDayOfWeek) continue;
    const delta = dayOffset * 24 * 60 + (targetMinuteOfDay - nowMinuteOfDay);
    if (delta < 0) continue;
    if (!includeCurrentMinute && delta === 0) continue;
    return delta;
  }
  return null;
}

function buildScheduledMinuteKey(
  settings: FranchiseeInvoiceRunSettings,
  parts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
  },
): string {
  return `${settings.brandKey}:${formatYmd(parts)}:${String(
    parts.hour,
  ).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export async function runFranchiseeInvoiceSchedulerTick(
  now = new Date(),
): Promise<void> {
  console.log(
    `[franchisee-invoices/scheduler] tick start now_utc=${now.toISOString()}`,
  );
  const settings = await getFranchiseeInvoiceRunSettings();
  console.log(
    `[franchisee-invoices/scheduler] tick settings enabled=${settings.scheduleEnabled} dow=${settings.scheduleDayOfWeek} time=${settings.scheduleTimeLocal} timezone=${settings.scheduleTimezone}`,
  );
  if (!settings.scheduleEnabled) {
    console.log("[franchisee-invoices/scheduler] tick skip reason=disabled");
    return;
  }

  const nowParts = getNowPartsInTimezone(now, settings.scheduleTimezone);
  const scheduleTime = parseHhmm(settings.scheduleTimeLocal);
  if (!scheduleTime) {
    console.log("[franchisee-invoices/scheduler] tick skip reason=bad_time");
    return;
  }
  const dueNow =
    nowParts.weekday === settings.scheduleDayOfWeek &&
    nowParts.hour === scheduleTime.hour &&
    nowParts.minute === scheduleTime.minute;
  const nextRunInMin = minutesUntilNextWeeklyRun(settings, nowParts);
  console.log(
    `[franchisee-invoices/scheduler] tick evaluate local_today=${formatYmd(
      nowParts,
    )} local_time=${String(nowParts.hour).padStart(2, "0")}:${String(
      nowParts.minute,
    ).padStart(
      2,
      "0",
    )} due_now=${dueNow} next_run_in=${nextRunInMin ?? "unknown"} minute(s)`,
  );
  if (!dueNow) return;

  const minuteKey = buildScheduledMinuteKey(settings, nowParts);
  if (lastScheduledMinuteKey === minuteKey) {
    console.log(
      `[franchisee-invoices/scheduler] tick skip reason=already_triggered minute_key=${minuteKey}`,
    );
    return;
  }
  lastScheduledMinuteKey = minuteKey;

  const asOf = formatYmd(nowParts);
  const result = await generateWeeklyFranchiseeInvoices({
    asOf,
    requestedByUserId: null,
    triggerType: "scheduled",
    sendEmails: true,
  });
  console.log(
    `[franchisee-invoices/scheduler] run success run_id=${result.runId} period=${result.periodStart}..${result.periodEnd} sent=${result.counts.invoicesSent} created=${result.counts.invoicesCreated}`,
  );
}

let schedulerRefreshTimer: NodeJS.Timeout | null = null;
let schedulerDueTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;
let schedulerRefreshRunning = false;
let schedulerPendingRefreshReason: string | null = null;
let lastScheduledMinuteKey: string | null = null;

function isSchedulerEnabledByEnv(): boolean {
  const enabledRaw = String(
    process.env.FRANCHISEE_INVOICE_SCHEDULER_ENABLED ?? "true",
  )
    .trim()
    .toLowerCase();
  return enabledRaw !== "false" && enabledRaw !== "0";
}

function schedulerRefreshIntervalMs(): number {
  const raw = Number.parseInt(
    String(
      process.env.FRANCHISEE_INVOICE_SCHEDULER_INTERVAL_MS ??
        DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS,
    ),
    10,
  );
  return Number.isFinite(raw) && raw >= MIN_SCHEDULER_REFRESH_INTERVAL_MS
    ? raw
    : DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS;
}

function clearSchedulerDueTimer(): void {
  if (!schedulerDueTimer) return;
  clearTimeout(schedulerDueTimer);
  schedulerDueTimer = null;
}

async function alertSchedulerFailure(
  context: string,
  error: unknown,
): Promise<void> {
  const detail = error instanceof Error ? error.message : "unknown error";
  console.error(`[franchisee-invoices/scheduler] ${context} failed:`, detail);
  await sendRustyFailureAlert({
    source: `franchisee_invoice_scheduler_${context}`,
    summary: "Franchisee invoice scheduler failed",
    detail,
    dedupeKey: `franchisee_invoice_scheduler_${context}:${detail}`,
  });
}

async function runScheduledDueTimer(): Promise<void> {
  schedulerDueTimer = null;
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    await runFranchiseeInvoiceSchedulerTick();
  } catch (error) {
    await alertSchedulerFailure("due_timer", error);
  } finally {
    schedulerRunning = false;
    void refreshFranchiseeInvoiceScheduler("post_due_timer");
  }
}

export async function refreshFranchiseeInvoiceScheduler(
  reason = "manual",
): Promise<void> {
  if (schedulerRefreshRunning) {
    schedulerPendingRefreshReason = reason;
    return;
  }
  schedulerRefreshRunning = true;

  try {
    if (!isSchedulerEnabledByEnv()) {
      clearSchedulerDueTimer();
      console.log(
        "[franchisee-invoices/scheduler] refresh skip reason=disabled_by_env",
      );
      return;
    }

    const now = new Date();
    console.log(
      `[franchisee-invoices/scheduler] refresh start reason=${reason} now_utc=${now.toISOString()}`,
    );
    const settings = await getFranchiseeInvoiceRunSettings();
    clearSchedulerDueTimer();
    if (!settings.scheduleEnabled) {
      console.log(
        "[franchisee-invoices/scheduler] refresh skip reason=schedule_disabled",
      );
      return;
    }

    const nowParts = getNowPartsInTimezone(now, settings.scheduleTimezone);
    const currentMinuteKey = buildScheduledMinuteKey(settings, nowParts);
    const includeCurrentMinute = lastScheduledMinuteKey !== currentMinuteKey;
    const nextRunInMin = minutesUntilNextWeeklyRun(
      settings,
      nowParts,
      includeCurrentMinute,
    );
    if (nextRunInMin == null) {
      console.log(
        "[franchisee-invoices/scheduler] refresh skip reason=no_next_run",
      );
      return;
    }

    const exactDelayMs = nextRunInMin * 60_000;
    const delayMs = Math.min(exactDelayMs, MAX_TIMEOUT_MS);
    const fireAt = new Date(now.getTime() + exactDelayMs).toISOString();
    schedulerDueTimer = setTimeout(() => {
      if (exactDelayMs > MAX_TIMEOUT_MS) {
        void refreshFranchiseeInvoiceScheduler("long_delay_refresh");
        return;
      }
      void runScheduledDueTimer();
    }, delayMs);
    console.log(
      `[franchisee-invoices/scheduler] next run scheduled in ${nextRunInMin} minute(s) fire_at_approx_utc=${fireAt}`,
    );
  } catch (error) {
    await alertSchedulerFailure("refresh", error);
  } finally {
    schedulerRefreshRunning = false;
    const pendingReason = schedulerPendingRefreshReason;
    schedulerPendingRefreshReason = null;
    if (pendingReason) {
      void refreshFranchiseeInvoiceScheduler(pendingReason);
    }
  }
}

export function startFranchiseeInvoiceScheduler(): void {
  if (schedulerRefreshTimer) return;
  if (!isSchedulerEnabledByEnv()) {
    console.log(
      "[franchisee-invoices/scheduler] disabled by env FRANCHISEE_INVOICE_SCHEDULER_ENABLED",
    );
    return;
  }
  const intervalMs = schedulerRefreshIntervalMs();
  schedulerRefreshTimer = setInterval(() => {
    void refreshFranchiseeInvoiceScheduler("periodic_refresh");
  }, intervalMs);
  console.log(
    `[franchisee-invoices/scheduler] started (refresh_interval=${intervalMs}ms)`,
  );
  void refreshFranchiseeInvoiceScheduler("initial");
}

export function stopFranchiseeInvoiceScheduler(): void {
  if (schedulerRefreshTimer) {
    clearInterval(schedulerRefreshTimer);
    schedulerRefreshTimer = null;
  }
  clearSchedulerDueTimer();
  schedulerRunning = false;
  schedulerRefreshRunning = false;
  schedulerPendingRefreshReason = null;
  lastScheduledMinuteKey = null;
}
