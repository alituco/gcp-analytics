import type { PoolClient } from "pg";

import { pool } from "../../config/db";
import { FranchiseeInvoiceRunError } from "./franchiseeInvoiceRunError";

const BRAND_KEY = "rusty_taco";
const BILL_COUNTRY = "United States";
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export type AccountingExportFund = "royalty" | "adFund" | "both";

export type AccountingExportSettings = {
  brandKey: string;
  tranIdTemplate: string;
  account: string;
  subsidiary: string;
  billCountry: string;
  updatedAt: string | null;
  customers: Array<{
    storeId: number;
    storeKey: string;
    storeName: string;
    customerName: string;
    includeInExport: boolean;
  }>;
};

export type SaveAccountingExportSettingsInput = {
  tranIdTemplate: string;
  account: string;
  subsidiary: string;
  customers: Array<{
    storeId: number;
    customerName: string;
    includeInExport: boolean;
  }>;
  updatedByUserId: number;
};

type ExportSettingsRow = {
  brand_key: string;
  tran_id_template: string;
  account: string;
  subsidiary: string;
  updated_at: Date | string | null;
};

type ExportCustomerRow = {
  store_id: string | number;
  store_key: string;
  store_name: string;
  customer_name: string | null;
  include_in_export: boolean | null;
};

type ExportInvoiceRow = {
  invoice_number: string;
  issue_date: string;
  store_key: string;
  store_name: string;
  customer_name: string | null;
  royalty_amount: string | number;
  ad_fund_amount: string | number;
};

function requiredText(value: unknown, field: string, maxLength = 200): string {
  const text = String(value ?? "").trim();
  if (!text) {
    throw new FranchiseeInvoiceRunError(`${field} is required`, 400);
  }
  if (text.length > maxLength) {
    throw new FranchiseeInvoiceRunError(
      `${field} must be ${maxLength} characters or fewer`,
      400,
    );
  }
  return text;
}

function assertYmd(value: string, field: string): void {
  if (!YMD_RE.test(value)) {
    throw new FranchiseeInvoiceRunError(`${field} must use YYYY-MM-DD`, 400);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new FranchiseeInvoiceRunError(
      `${field} must be a valid calendar date`,
      400,
    );
  }
}

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function usDate(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${Number(month)}/${Number(day)}/${year}`;
}

function defaultCustomerName(storeKey: string, storeName: string): string {
  if (storeKey === "3972") return `${storeKey} - ${storeName}`;
  if (storeKey === "536") return `0536-${storeName}`;
  return `${storeKey}-${storeName}`;
}

function dateText(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function moneyText(value: string | number): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "0.00";
  const rounded = Math.round((amount + Number.EPSILON) * 100) / 100;
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(2);
}

function renderTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (token, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : token,
  );
}

async function loadBaseSettings(): Promise<ExportSettingsRow> {
  const { rows } = await pool.query<ExportSettingsRow>(
    `
      SELECT
        brand_key,
        tran_id_template,
        account,
        subsidiary,
        updated_at
      FROM public.franchisee_invoice_accounting_export_settings
      WHERE brand_key = $1
      LIMIT 1
    `,
    [BRAND_KEY],
  );
  const row = rows[0];
  if (!row) {
    throw new FranchiseeInvoiceRunError(
      "accounting export settings are missing; run migration 0014 first",
      500,
    );
  }
  return row;
}

async function loadCustomerRows(): Promise<ExportCustomerRow[]> {
  const { rows } = await pool.query<ExportCustomerRow>(
    `
      SELECT
        s.id AS store_id,
        s.store_key,
        s.display_name AS store_name,
        c.customer_name,
        c.include_in_export
      FROM public.stores s
      LEFT JOIN public.franchisee_invoice_accounting_customers c
        ON c.brand_key = s.brand_key
       AND c.store_id = s.id
      WHERE s.brand_key = $1
        AND s.is_active = true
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
  return rows;
}

export async function getAccountingExportSettings(): Promise<AccountingExportSettings> {
  const [settings, customers] = await Promise.all([
    loadBaseSettings(),
    loadCustomerRows(),
  ]);
  return {
    brandKey: settings.brand_key,
    tranIdTemplate: settings.tran_id_template,
    account: settings.account,
    subsidiary: settings.subsidiary,
    billCountry: BILL_COUNTRY,
    updatedAt: dateText(settings.updated_at),
    customers: customers.map((row) => ({
      storeId: Number(row.store_id),
      storeKey: row.store_key,
      storeName: row.store_name,
      customerName:
        row.customer_name ?? defaultCustomerName(row.store_key, row.store_name),
      includeInExport: row.include_in_export ?? true,
    })),
  };
}

export async function saveAccountingExportSettings(
  input: SaveAccountingExportSettingsInput,
): Promise<AccountingExportSettings> {
  const tranIdTemplate = requiredText(
    input.tranIdTemplate,
    "tranId template",
    300,
  );
  const account = requiredText(input.account, "account", 120);
  const subsidiary = requiredText(input.subsidiary, "subsidiary", 120);
  const customers = input.customers.map((customer) => ({
    storeId: Math.trunc(Number(customer.storeId)),
    customerName: requiredText(customer.customerName, "customer", 300),
    includeInExport: customer.includeInExport !== false,
  }));
  if (customers.some((customer) => customer.storeId <= 0)) {
    throw new FranchiseeInvoiceRunError(
      "customer storeId must be a positive integer",
      400,
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `
        INSERT INTO public.franchisee_invoice_accounting_export_settings (
          brand_key,
          tran_id_template,
          account,
          subsidiary,
          updated_by_user_id,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (brand_key)
        DO UPDATE SET
          tran_id_template = EXCLUDED.tran_id_template,
          account = EXCLUDED.account,
          subsidiary = EXCLUDED.subsidiary,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
      `,
      [BRAND_KEY, tranIdTemplate, account, subsidiary, input.updatedByUserId],
    );

    for (const customer of customers) {
      await upsertCustomer(client, customer, input.updatedByUserId);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return getAccountingExportSettings();
}

async function upsertCustomer(
  client: PoolClient,
  customer: {
    storeId: number;
    customerName: string;
    includeInExport: boolean;
  },
  updatedByUserId: number,
): Promise<void> {
  const result = await client.query(
    `
      INSERT INTO public.franchisee_invoice_accounting_customers (
        brand_key,
        store_id,
        customer_name,
        include_in_export,
        updated_by_user_id,
        updated_at
      )
      SELECT $1, s.id, $3, $4, $5, now()
      FROM public.stores s
      WHERE s.id = $2
        AND s.brand_key = $1
      ON CONFLICT (brand_key, store_id)
      DO UPDATE SET
        customer_name = EXCLUDED.customer_name,
        include_in_export = EXCLUDED.include_in_export,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
    `,
    [
      BRAND_KEY,
      customer.storeId,
      customer.customerName,
      customer.includeInExport,
      updatedByUserId,
    ],
  );
  if (result.rowCount !== 1) {
    throw new FranchiseeInvoiceRunError(
      `store ${customer.storeId} was not found for accounting customer`,
      400,
    );
  }
}

async function fiscalWeekLabel(weekEnd: string): Promise<string> {
  const { rows } = await pool.query<{
    period_number: number;
    week_number: number;
  }>(
    `
      SELECT
        period_number,
        (floor(($2::date - start_date)::numeric / 7) + 1)::int AS week_number
      FROM public.fiscal_periods
      WHERE brand_key = $1
        AND $2::date BETWEEN start_date AND end_date
      LIMIT 1
    `,
    [BRAND_KEY, weekEnd],
  );
  const row = rows[0];
  if (!row) {
    throw new FranchiseeInvoiceRunError(
      `no fiscal period contains week ending ${weekEnd}`,
      400,
    );
  }
  return `P${Number(row.period_number)}W${Number(row.week_number)}`;
}

async function loadExportInvoices(
  periodStart: string,
  periodEnd: string,
  invoiceIds: number[] | null,
): Promise<ExportInvoiceRow[]> {
  const { rows } = await pool.query<ExportInvoiceRow>(
    `
      SELECT
        i.invoice_number,
        i.issue_date::text AS issue_date,
        COALESCE(l.store_key_snapshot, s.store_key) AS store_key,
        COALESCE(l.store_name_snapshot, s.display_name) AS store_name,
        c.customer_name,
        COALESCE(SUM(l.line_amount) FILTER (
          WHERE l.fee_type = 'royalty'
        ), 0)::numeric(14,2) AS royalty_amount,
        COALESCE(SUM(l.line_amount) FILTER (
          WHERE l.fee_type = 'ad_fund'
        ), 0)::numeric(14,2) AS ad_fund_amount
      FROM public.franchisee_invoices i
      JOIN public.franchisee_invoice_lines l
        ON l.invoice_id = i.id
      JOIN public.stores s
        ON s.id = l.store_id
      LEFT JOIN public.franchisee_invoice_accounting_customers c
        ON c.brand_key = i.brand_key
       AND c.store_id = l.store_id
      WHERE i.brand_key = $1
        AND i.invoice_period_start = $2::date
        AND i.invoice_period_end = $3::date
        AND i.status IN ('sent', 'partially_paid', 'paid')
        AND ($4::bigint[] IS NULL OR i.id = ANY($4::bigint[]))
        AND COALESCE(c.include_in_export, true) = true
      GROUP BY
        i.id,
        i.invoice_number,
        i.issue_date,
        l.store_id,
        l.store_key_snapshot,
        l.store_name_snapshot,
        s.store_key,
        s.display_name,
        c.customer_name
      ORDER BY
        CASE
          WHEN COALESCE(l.store_key_snapshot, s.store_key) ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(COALESCE(l.store_key_snapshot, s.store_key), '0'), ''), '0')::int
          ELSE 2147483647
        END,
        COALESCE(l.store_name_snapshot, s.display_name)
    `,
    [BRAND_KEY, periodStart, periodEnd, invoiceIds],
  );
  return rows;
}

export async function buildAccountingInvoiceCsv(input: {
  weekEnd: string;
  fund: AccountingExportFund;
  /** Restricts automated exports to invoices from one run; omitted for the page export. */
  invoiceIds?: number[];
}): Promise<{
  csv: string;
  filename: string;
  rowCount: number;
  periodStart: string;
  periodEnd: string;
  fiscalLabel: string;
}> {
  assertYmd(input.weekEnd, "weekEnd");
  if (new Date(`${input.weekEnd}T00:00:00Z`).getUTCDay() !== 0) {
    throw new FranchiseeInvoiceRunError("weekEnd must be a Sunday", 400);
  }
  if (!(["royalty", "adFund", "both"] as string[]).includes(input.fund)) {
    throw new FranchiseeInvoiceRunError(
      "fund must be royalty, adFund, or both",
      400,
    );
  }

  const invoiceIds =
    input.invoiceIds === undefined ? null : [...new Set(input.invoiceIds)];
  if (invoiceIds?.some((id) => !Number.isSafeInteger(id) || id <= 0) ?? false) {
    throw new FranchiseeInvoiceRunError(
      "invoiceIds must contain positive integers",
      400,
    );
  }

  const periodStart = addDays(input.weekEnd, -6);
  const [settings, fiscalLabel, invoices] = await Promise.all([
    loadBaseSettings(),
    fiscalWeekLabel(input.weekEnd),
    loadExportInvoices(periodStart, input.weekEnd, invoiceIds),
  ]);

  const headers = [
    "customer",
    "memo",
    "tranDate",
    "tranId",
    "Account",
    "itemLine_Item",
    "Subsidiary",
    "itemLine_Rate",
    "billCountry",
  ];
  const outputRows: string[][] = [];
  const feeKinds: Array<"royalty" | "adFund"> =
    input.fund === "both" ? ["royalty", "adFund"] : [input.fund];

  for (const invoice of invoices) {
    const customer =
      invoice.customer_name ??
      defaultCustomerName(invoice.store_key, invoice.store_name);
    const templateValues = {
      customer,
      storeKey: invoice.store_key,
      storeName: invoice.store_name,
      period: fiscalLabel,
      weekEnd: usDate(input.weekEnd),
      invoiceNumber: invoice.invoice_number,
    };
    const tranId = renderTemplate(settings.tran_id_template, templateValues);

    for (const feeKind of feeKinds) {
      const royalty = feeKind === "royalty";
      const amount = royalty ? invoice.royalty_amount : invoice.ad_fund_amount;
      if (Number(amount) === 0) continue;

      const fundLabel = royalty ? "Royalty Fund" : "Advertising Fund";
      outputRows.push([
        customer,
        `${customer},${fundLabel} (${fiscalLabel})`,
        usDate(invoice.issue_date),
        tranId,
        settings.account,
        royalty ? "Royalty" : "Advertising Fund",
        settings.subsidiary,
        moneyText(amount),
        BILL_COUNTRY,
      ]);
    }
  }

  const csv = [headers, ...outputRows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
  const fundName =
    input.fund === "royalty"
      ? "Royalty_Fund"
      : input.fund === "adFund"
        ? "Advertising_Fund"
        : "Royalty_and_Advertising_Fund";

  return {
    csv: `${csv}\r\n`,
    filename: `RT_${fundName}_${fiscalLabel}_${input.weekEnd}.csv`,
    rowCount: outputRows.length,
    periodStart,
    periodEnd: input.weekEnd,
    fiscalLabel,
  };
}
