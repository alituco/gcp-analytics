import { auditUser } from "../services/auth/impersonation";
import type { Request, Response } from "express";

import {
  FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
  getFranchiseeInvoiceAdminStoreDetail,
  listFranchiseeInvoiceAdminStores,
  saveInvoiceStoreConfig,
  updateInvoiceAdminStoreRatePeriod,
  upsertInvoiceAdminStoreRatePeriod,
  type InvoiceRecipientType,
  type InvoiceAdminRateKind,
} from "../repositories/franchiseeInvoiceAdmin.repo";
import {
  generateWeeklyFranchiseeInvoices,
  getWeeklyFranchiseeInvoiceTestEmailStatus,
  getFranchiseeInvoiceDetail,
  getFranchiseeInvoiceRunSettings,
  listRecentFranchiseeInvoices,
  refreshFranchiseeInvoiceScheduler,
  saveFranchiseeInvoiceRunSettings,
  queueWeeklyFranchiseeInvoiceTestEmail,
} from "../services/franchiseeInvoices/franchiseeInvoiceRun.service";
import { FranchiseeInvoiceRunError } from "../services/franchiseeInvoices/franchiseeInvoiceRunError";
import {
  buildAccountingInvoiceCsv,
  getAccountingExportSettings,
  saveAccountingExportSettings,
  type AccountingExportFund,
} from "../services/franchiseeInvoices/franchiseeInvoiceAccountingExport.service";
import {
  getRustyPlumSettings,
  resolveEffectiveRustyPlumStoreIds,
} from "../services/rusty/rustyPlumSettings.service";
import { getBrandStoreMetadata } from "../repositories/stores.repo";
import {
  requireCapability,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseStoreId(raw: unknown): number | null {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parsePositiveInt(raw: unknown): number | null {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseRateKind(raw: unknown): InvoiceAdminRateKind | null {
  const value = String(raw ?? "").trim();
  if (value === "royalty") return "royalty";
  if (value === "adFund" || value === "ad_fund") return "adFund";
  return null;
}

function parseNonNegativeMoney(raw: unknown, field: string): number {
  const n =
    typeof raw === "number" ? raw : Number(String(raw ?? "").trim() || "0");
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${field} must be a non-negative number`);
  }
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseYmd(raw: unknown, field: string): string {
  if (typeof raw !== "string") {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const trimmed = raw.trim();
  if (!YMD_RE.test(trimmed)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== trimmed
  ) {
    throw new Error(`${field} must be a valid calendar date`);
  }
  return trimmed;
}

function parseRateBps(raw: unknown, field: string): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${field} must be a non-negative number`);
  }

  // Accept either decimal rates (0.05) or percent rates (5).
  const decimal = n <= 1 ? n : n <= 100 ? n / 100 : NaN;
  if (!Number.isFinite(decimal) || decimal < 0 || decimal > 1) {
    throw new Error(`${field} must be between 0 and 1, or 0 and 100%`);
  }
  return Math.round(decimal * 10000);
}

function parseRecipients(raw: unknown): Array<{
  email: string;
  recipientName: string | null;
  recipientType: InvoiceRecipientType;
}> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const recipients: Array<{
    email: string;
    recipientName: string | null;
    recipientType: InvoiceRecipientType;
  }> = [];

  for (const item of raw) {
    const record: Record<string, unknown> =
      item && typeof item === "object"
        ? (item as Record<string, unknown>)
        : { email: item };
    const email = String(record.email ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) {
      throw new Error(`invalid recipient email: ${email}`);
    }
    const recipientType: InvoiceRecipientType =
      record.recipientType === "cc" || record.recipient_type === "cc"
        ? "cc"
        : "to";
    const key = `${recipientType}:${email}`;
    if (seen.has(key)) {
      throw new Error(`duplicate ${recipientType} recipient: ${email}`);
    }
    seen.add(key);
    const rawName =
      typeof record.recipientName === "string"
        ? record.recipientName
        : typeof record.recipient_name === "string"
          ? record.recipient_name
          : "";
    const recipientName = rawName.trim() ? rawName.trim() : null;
    recipients.push({ email, recipientName, recipientType });
  }

  return recipients;
}

function parseEmailList(raw: unknown): string[] {
  const values = Array.isArray(raw)
    ? raw
    : String(raw ?? "")
        .split(/[\s,;]+/)
        .filter(Boolean);
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const value of values) {
    const email = String(value ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) {
      throw new Error(`invalid summary recipient email: ${email}`);
    }
    if (seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return emails;
}

async function requireInvoiceAdmin(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  const cap = requireCapability(authz, "rusty.plum.admin");
  if (!cap.ok) {
    res.status(cap.status).json({ error: cap.error, detail: cap.detail });
    return null;
  }
  if (!authz.hasBrandAccess(FRANCHISEE_INVOICE_ADMIN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: `no access to brand: ${FRANCHISEE_INVOICE_ADMIN_BRAND_KEY}`,
    });
    return null;
  }
  return authz;
}

async function loadDailyChecklistStoreIds(): Promise<Set<number>> {
  const [settings, stores] = await Promise.all([
    getRustyPlumSettings(),
    getBrandStoreMetadata(FRANCHISEE_INVOICE_ADMIN_BRAND_KEY),
  ]);
  const availableStoreIds = stores
    .map((store) => normalizeStoreIdNum(store.store_key))
    .filter((storeId): storeId is number => storeId !== null);
  return new Set(
    resolveEffectiveRustyPlumStoreIds({
      availableStoreIds,
      storeMode: settings.storeMode,
      selectedStoreIds: settings.selectedStoreIds,
    }),
  );
}

export async function getFranchiseeInvoiceAdmin(req: Request, res: Response) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    const dailyChecklistStoreIds = await loadDailyChecklistStoreIds();
    const [stores, settings, recentInvoices] = await Promise.all([
      listFranchiseeInvoiceAdminStores({
        dailyChecklistStoreIds,
      }),
      getFranchiseeInvoiceRunSettings(),
      listRecentFranchiseeInvoices(50),
    ]);
    const activeStores = stores.filter((s) => s.inDailySalesChecklist);
    const invoiceChecklistStores = stores.filter((s) => s.willGenerateInvoice);
    const emailReadyStores = stores.filter(
      (s) =>
        s.willGenerateInvoice &&
        s.invoiceEmailEnabled &&
        (Boolean(settings.recipientOverrideEmail) ||
          s.recipients.some((r) => r.isActive)),
    );

    return res.json({
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      syncedFromReportKey: "plum_daily_sales",
      settings,
      counts: {
        stores: stores.length,
        dailyChecklistStores: activeStores.length,
        invoiceChecklistStores: invoiceChecklistStores.length,
        emailReadyStores: emailReadyStores.length,
        storesMissingRecipients: activeStores.filter(
          (s) =>
            s.invoiceGenerationEnabled &&
            s.invoiceEmailEnabled &&
            s.recipients.length === 0 &&
            !settings.recipientOverrideEmail,
        ).length,
        storesMissingRates: activeStores.filter(
          (s) =>
            s.invoiceGenerationEnabled &&
            (s.royaltyRate === null || s.adFundRate === null),
        ).length,
      },
      stores,
      recentInvoices,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to load invoice admin";
    return res.status(500).json({ error: "invoice_admin_failed", detail });
  }
}

export async function getFranchiseeInvoiceAdminStore(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const storeId = parseStoreId(req.params.storeId);
  if (!storeId) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  try {
    const dailyChecklistStoreIds = await loadDailyChecklistStoreIds();
    const store = await getFranchiseeInvoiceAdminStoreDetail({
      storeId,
      dailyChecklistStoreIds,
    });
    if (!store) return res.status(404).json({ error: "store_not_found" });
    return res.json({ brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY, store });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to load store detail";
    return res.status(500).json({ error: "invoice_store_failed", detail });
  }
}

export async function putFranchiseeInvoiceAdminStoreConfig(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const storeId = parseStoreId(req.params.storeId);
  if (!storeId) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  try {
    const invoiceEmailEnabled =
      typeof req.body?.invoiceEmailEnabled === "boolean"
        ? req.body.invoiceEmailEnabled
        : true;
    const invoiceGenerationEnabled =
      typeof req.body?.invoiceGenerationEnabled === "boolean"
        ? req.body.invoiceGenerationEnabled
        : true;
    const missingSalesThreshold = parseNonNegativeMoney(
      req.body?.missingSalesThreshold ?? 100,
      "missingSalesThreshold",
    );
    const recipients = parseRecipients(req.body?.recipients);

    await saveInvoiceStoreConfig({
      storeId,
      invoiceGenerationEnabled,
      invoiceEmailEnabled,
      missingSalesThreshold,
      recipients,
      updatedByUserId: auditUser(req, authz.user).id,
    });

    const dailyChecklistStoreIds = await loadDailyChecklistStoreIds();
    const store = await getFranchiseeInvoiceAdminStoreDetail({
      storeId,
      dailyChecklistStoreIds,
    });
    return res.json({
      ok: true,
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      store,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to save store config";
    return res.status(400).json({ error: "bad_request", detail });
  }
}

export async function getFranchiseeInvoiceAdminSettings(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    return res.json({
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      settings: await getFranchiseeInvoiceRunSettings(),
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to load settings";
    return res.status(500).json({ error: "invoice_settings_failed", detail });
  }
}

export async function putFranchiseeInvoiceAdminSettings(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    const settings = await saveFranchiseeInvoiceRunSettings({
      scheduleEnabled: req.body?.scheduleEnabled === true,
      scheduleDayOfWeek: Number.parseInt(
        String(req.body?.scheduleDayOfWeek ?? "2"),
        10,
      ),
      scheduleTimeLocal: String(req.body?.scheduleTimeLocal ?? "08:00"),
      scheduleTimezone: String(req.body?.scheduleTimezone ?? "America/Phoenix"),
      recipientOverrideEmail:
        req.body?.recipientOverrideEmail === null ||
        req.body?.recipientOverrideEmail === undefined
          ? null
          : String(req.body.recipientOverrideEmail),
      summaryRecipientEmails: parseEmailList(req.body?.summaryRecipientEmails),
      subjectLabel: String(req.body?.subjectLabel ?? "TEST / INTERNAL REVIEW"),
      missingSalesThreshold: parseNonNegativeMoney(
        req.body?.missingSalesThreshold ?? 100,
        "missingSalesThreshold",
      ),
      updatedByUserId: auditUser(req, authz.user).id,
    });
    void refreshFranchiseeInvoiceScheduler("settings_update");
    return res.json({
      ok: true,
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      settings,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to save settings";
    return res.status(400).json({ error: "bad_request", detail });
  }
}

export async function getFranchiseeInvoiceAccountingExportSettings(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    return res.json({
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      settings: await getAccountingExportSettings(),
    });
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message
        : "failed to load accounting export settings";
    return res.status(500).json({
      error: "accounting_export_settings_failed",
      detail,
    });
  }
}

export async function putFranchiseeInvoiceAccountingExportSettings(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    const customers = Array.isArray(req.body?.customers)
      ? req.body.customers.map((customer: unknown) => {
          const record =
            customer && typeof customer === "object"
              ? (customer as Record<string, unknown>)
              : {};
          return {
            storeId: Number(record.storeId),
            customerName: String(record.customerName ?? ""),
            includeInExport: record.includeInExport !== false,
          };
        })
      : [];
    const settings = await saveAccountingExportSettings({
      tranIdTemplate: String(req.body?.tranIdTemplate ?? "{customer}"),
      account: String(req.body?.account ?? "12100"),
      subsidiary: String(req.body?.subsidiary ?? "32"),
      customers,
      updatedByUserId: auditUser(req, authz.user).id,
    });
    return res.json({
      ok: true,
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      settings,
    });
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message
        : "failed to save accounting export settings";
    const status =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 400;
    return res.status(status).json({ error: "bad_request", detail });
  }
}

export async function getFranchiseeInvoiceAccountingExport(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    const weekEnd = parseYmd(req.query.weekEnd, "weekEnd");
    const fundValue = String(req.query.fund ?? "both").trim();
    if (!(["royalty", "adFund", "both"] as string[]).includes(fundValue)) {
      return res.status(400).json({
        error: "bad_request",
        detail: "fund must be royalty, adFund, or both",
      });
    }
    const result = await buildAccountingInvoiceCsv({
      weekEnd,
      fund: fundValue as AccountingExportFund,
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message
        : "failed to create accounting export";
    const status =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 500;
    return res.status(status).json({
      error: "accounting_export_failed",
      detail,
    });
  }
}

export async function postFranchiseeInvoiceAdminGenerateRun(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    const asOf =
      typeof req.body?.asOf === "string"
        ? parseYmd(req.body.asOf, "asOf")
        : new Date().toISOString().slice(0, 10);
    const storeId =
      req.body?.storeId === null || req.body?.storeId === undefined
        ? null
        : parseStoreId(req.body.storeId);
    if (
      req.body?.storeId !== null &&
      req.body?.storeId !== undefined &&
      !storeId
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeId must be a positive integer",
      });
    }
    const result = await generateWeeklyFranchiseeInvoices({
      asOf,
      requestedByUserId: auditUser(req, authz.user).id,
      triggerType: "manual",
      sendEmails: req.body?.sendEmails !== false,
      forceExisting: req.body?.forceExisting === true,
      storeId,
    });
    return res.json(result);
  } catch (error) {
    const statusCode =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 500;
    const detail =
      error instanceof Error ? error.message : "failed to generate invoices";
    return res
      .status(statusCode)
      .json({ error: "invoice_generation_failed", detail });
  }
}

export async function postFranchiseeInvoiceAdminTestEmail(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  try {
    if (req.body?.confirmation !== true) {
      return res.status(400).json({
        error: "bad_request",
        detail: "confirmation must be true before sending test emails",
      });
    }
    const asOf =
      req.body?.asOf === undefined
        ? undefined
        : parseYmd(req.body.asOf, "asOf");
    const result = await queueWeeklyFranchiseeInvoiceTestEmail({
      asOf,
      recipientEmail: String(req.body?.recipientEmail ?? ""),
      idempotencyKey: String(req.body?.idempotencyKey ?? ""),
      // This ID also owns the test run and gates status polling. Keep the
      // effective account; the impersonation request audit records the admin.
      requestedByUserId: authz.user.id,
    });
    return res.status("status" in result ? 202 : 200).json(result);
  } catch (error) {
    const statusCode =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 500;
    const detail =
      error instanceof Error ? error.message : "failed to send test emails";
    return res
      .status(statusCode)
      .json({ error: "invoice_test_email_failed", detail });
  }
}

export async function getFranchiseeInvoiceAdminTestEmailStatus(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const testRunId = parsePositiveInt(req.params.testRunId);
  if (!testRunId) {
    return res.status(400).json({
      error: "bad_request",
      detail: "testRunId must be a positive integer",
    });
  }
  try {
    const result = await getWeeklyFranchiseeInvoiceTestEmailStatus({
      testRunId,
      // This ID also owns the test run and gates status polling. Keep the
      // effective account; the impersonation request audit records the admin.
      requestedByUserId: authz.user.id,
    });
    return res.status("status" in result ? 202 : 200).json(result);
  } catch (error) {
    const statusCode =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 500;
    const detail =
      error instanceof Error
        ? error.message
        : "failed to load test email status";
    return res
      .status(statusCode)
      .json({ error: "invoice_test_email_status_failed", detail });
  }
}

export async function postFranchiseeInvoiceAdminStoreInvoiceSend(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const storeId = parseStoreId(req.params.storeId);
  if (!storeId) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  try {
    const asOf =
      typeof req.body?.asOf === "string"
        ? parseYmd(req.body.asOf, "asOf")
        : new Date().toISOString().slice(0, 10);
    const result = await generateWeeklyFranchiseeInvoices({
      asOf,
      requestedByUserId: auditUser(req, authz.user).id,
      triggerType: "manual",
      sendEmails: req.body?.sendEmails !== false,
      forceExisting: req.body?.forceExisting !== false,
      storeId,
    });
    return res.json(result);
  } catch (error) {
    const statusCode =
      error instanceof FranchiseeInvoiceRunError ? error.statusCode : 500;
    const detail =
      error instanceof Error ? error.message : "failed to send store invoice";
    return res
      .status(statusCode)
      .json({ error: "store_invoice_send_failed", detail });
  }
}

export async function getFranchiseeInvoiceAdminInvoice(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const invoiceId = parsePositiveInt(req.params.invoiceId);
  if (!invoiceId) {
    return res.status(400).json({ error: "invalid invoiceId path parameter" });
  }

  try {
    const invoice = await getFranchiseeInvoiceDetail(invoiceId);
    if (!invoice) return res.status(404).json({ error: "invoice_not_found" });
    return res.json({
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      invoice,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to load invoice";
    return res.status(500).json({ error: "invoice_detail_failed", detail });
  }
}

export async function postFranchiseeInvoiceAdminStoreRate(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const storeId = parseStoreId(req.params.storeId);
  if (!storeId) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  try {
    const kind = parseRateKind(req.body?.kind);
    if (!kind) {
      return res.status(400).json({
        error: "bad_request",
        detail: "kind must be royalty or adFund",
      });
    }
    const effectiveStartDate = parseYmd(
      req.body?.effectiveStartDate,
      "effectiveStartDate",
    );
    const effectiveEndDate =
      req.body?.effectiveEndDate === null ||
      req.body?.effectiveEndDate === undefined ||
      req.body?.effectiveEndDate === ""
        ? null
        : parseYmd(req.body?.effectiveEndDate, "effectiveEndDate");
    if (effectiveEndDate !== null && effectiveStartDate > effectiveEndDate) {
      return res.status(400).json({
        error: "bad_request",
        detail: "effectiveEndDate must be on or after effectiveStartDate",
      });
    }
    const rateBps = parseRateBps(req.body?.rate, "rate");
    if (rateBps === null) {
      return res.status(400).json({
        error: "bad_request",
        detail: "rate is required",
      });
    }

    await upsertInvoiceAdminStoreRatePeriod({
      storeId,
      kind,
      effectiveStartDate,
      effectiveEndDate,
      rateBps,
      changedByUserId: auditUser(req, authz.user).id,
    });

    const dailyChecklistStoreIds = await loadDailyChecklistStoreIds();
    const store = await getFranchiseeInvoiceAdminStoreDetail({
      storeId,
      dailyChecklistStoreIds,
    });
    return res.json({
      ok: true,
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      store,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to save rate period";
    return res.status(400).json({ error: "bad_request", detail });
  }
}

export async function putFranchiseeInvoiceAdminStoreRate(
  req: Request,
  res: Response,
) {
  const authz = await requireInvoiceAdmin(req, res);
  if (!authz) return;

  const storeId = parseStoreId(req.params.storeId);
  if (!storeId) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }
  const kind = parseRateKind(req.params.kind);
  if (!kind) {
    return res.status(400).json({ error: "invalid rate kind path parameter" });
  }
  const rateId = parsePositiveInt(req.params.rateId);
  if (!rateId) {
    return res.status(400).json({ error: "invalid rateId path parameter" });
  }

  try {
    const effectiveStartDate = parseYmd(
      req.body?.effectiveStartDate,
      "effectiveStartDate",
    );
    const effectiveEndDate = parseYmd(
      req.body?.effectiveEndDate,
      "effectiveEndDate",
    );
    if (effectiveStartDate > effectiveEndDate) {
      return res.status(400).json({
        error: "bad_request",
        detail: "effectiveEndDate must be on or after effectiveStartDate",
      });
    }
    const rateBps = parseRateBps(req.body?.rate, "rate");
    if (rateBps === null) {
      return res.status(400).json({
        error: "bad_request",
        detail: "rate is required",
      });
    }

    await updateInvoiceAdminStoreRatePeriod({
      storeId,
      kind,
      rateId,
      effectiveStartDate,
      effectiveEndDate,
      rateBps,
      changedByUserId: auditUser(req, authz.user).id,
    });

    const dailyChecklistStoreIds = await loadDailyChecklistStoreIds();
    const store = await getFranchiseeInvoiceAdminStoreDetail({
      storeId,
      dailyChecklistStoreIds,
    });
    return res.json({
      ok: true,
      brandKey: FRANCHISEE_INVOICE_ADMIN_BRAND_KEY,
      store,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "failed to update rate period";
    return res.status(400).json({ error: "bad_request", detail });
  }
}
