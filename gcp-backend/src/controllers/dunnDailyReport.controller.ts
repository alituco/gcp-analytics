import { auditUser } from "../services/auth/impersonation";
import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
import { canReadAccessModule } from "../services/accessV2/readBoundary";
import type { Request, Response } from "express";
import { generateDailyFlashPdf } from "../services/reports/dailyFlash.template";
import {
  generateDunnDailyComparisonPdf,
  generateDunnWtdSummaryPdf,
} from "../services/reports/dunnWtdSummary.template";
import {
  buildDunnDailyComparisonReport,
  buildDunnDailySalesReport,
  buildDunnDailyTrafficReport,
  buildDunnWtdSummaryReport,
  DunnDailyReportCoverageError,
  getDunnDailyReportReadiness,
} from "../services/reports/dunnDailyFlash.service";
import {
  DUNN_REPORT_GROUPS,
  listDunnDailyReportStores,
  saveDunnDailyReportStoreOptions,
  type DunnReportGroup,
} from "../repositories/dunnDailyReport.repo";
import {
  DunnDailyReportSettingsValidationError,
  getDunnDailyReportSettings,
  saveDunnDailyReportSettings,
} from "../services/dunn/dunnDailyReportSettings.service";
import {
  DunnDailyReportDeliveryError,
  listDunnDailyReportRuns,
  sendDunnDailyReportManually,
} from "../services/dunn/dunnDailyReportDelivery.service";
import { refreshDunnDailyReportScheduler } from "../services/dunn/dunnDailyReportScheduler.service";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
  type RequestAuthContext,
} from "../services/auth/authorization.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const REPORT_TIMEZONE = "America/Los_Angeles";

function parseStoreIds(raw: unknown): number[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return null;
  const values = new Set<number>();
  for (const value of raw) {
    const parsed = Number.parseInt(String(value), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    values.add(parsed);
  }
  return [...values].sort((a, b) => a - b);
}

function isYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function yesterdayInReportTimezone(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: REPORT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const today = `${value("year")}-${value("month")}-${value("day")}`;
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function requireAsOf(raw: unknown, res: Response): string | null {
  const asOf = String(raw ?? "").trim();
  if (!isYmd(asOf)) {
    res.status(400).json({
      error: "bad_request",
      detail: "asOf is required (YYYY-MM-DD)",
    });
    return null;
  }
  const maxAsOf = yesterdayInReportTimezone();
  if (asOf > maxAsOf) {
    res.status(400).json({
      error: "bad_request",
      detail: `asOf cannot be later than ${maxAsOf}`,
    });
    return null;
  }
  return asOf;
}

async function resolveDunnAdminScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<{ authz: RequestAuthContext; storeIds: number[] } | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  const capability = requireCapability(authz, "dunn.plum.admin");
  if (!capability.ok && !canReadAccessModule("daily-reports", DUNN_BRAND_KEY)) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }
  const scoped = resolveScopedStoreIdNums(
    authz,
    DUNN_BRAND_KEY,
    requestedStoreIds,
  );
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }
  return { authz, storeIds: scoped.storeIds };
}

async function resolveReportStoreIds(
  req: Request,
  res: Response,
  rawStoreIds: unknown,
): Promise<{ authz: RequestAuthContext; storeIds: number[] } | null> {
  const parsed = parseStoreIds(rawStoreIds);
  if (parsed === null) {
    res.status(400).json({
      error: "bad_request",
      detail: "storeIds must be an array of positive integers",
    });
    return null;
  }
  const allowed = await resolveDunnAdminScope(req, res);
  if (!allowed) return null;
  const requested =
    parsed && parsed.length > 0
      ? parsed
      : (await getDunnDailyReportSettings()).selectedStoreIds.filter((id) =>
          allowed.storeIds.includes(id),
        );
  if (requested.length === 0) {
    res.status(400).json({
      error: "bad_request",
      detail: "the Dunn report checklist has no selected stores",
    });
    return null;
  }
  return resolveDunnAdminScope(req, res, requested);
}

/** Reporting bootstrap deliberately excludes scheduler and recipient settings. */
export async function getDunnReportOptions(req: Request, res: Response) {
  const scoped = await resolveDunnAdminScope(req, res);
  if (!scoped) return;
  const allowed = new Set(scoped.storeIds);
  const [stores, settings] = await Promise.all([
    listDunnDailyReportStores(),
    getDunnDailyReportSettings(),
  ]);
  const selected = new Set(settings.selectedStoreIds);
  return res.json({
    brandKey: DUNN_BRAND_KEY,
    stores: stores
      .filter(
        (store) =>
          allowed.has(store.storeIdNum) && selected.has(store.storeIdNum),
      )
      .map(({ storeIdNum, storeKey, displayName }) => ({
        storeIdNum,
        storeKey,
        displayName,
      })),
    reportTypes: ["sales", "traffic", "wtd-summary", "daily-comparison"],
  });
}

function reportError(res: Response, error: unknown) {
  if (error instanceof DunnDailyReportCoverageError) {
    return res.status(409).json({
      error: "report_not_ready",
      detail: error.message,
      readiness: error.readiness,
    });
  }
  const detail = error instanceof Error ? error.message : "unknown error";
  return res.status(502).json({ error: "report_generation_failed", detail });
}

export async function getDunnReportSettings(req: Request, res: Response) {
  const scoped = await resolveDunnAdminScope(req, res);
  if (!scoped) return;
  try {
    const [settings, stores] = await Promise.all([
      getDunnDailyReportSettings(),
      listDunnDailyReportStores(),
    ]);
    const allowed = new Set(scoped.storeIds);
    return res.status(200).json({
      settings: {
        ...settings,
        selectedStoreIds: settings.selectedStoreIds.filter((storeId) =>
          allowed.has(storeId),
        ),
      },
      stores: stores.filter((store) => allowed.has(store.storeIdNum)),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

export async function putDunnReportSettings(req: Request, res: Response) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const selectedStoreIds = parseStoreIds(body.selectedStoreIds);
  if (!selectedStoreIds || selectedStoreIds.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "select at least one Dunn store",
    });
  }
  const scoped = await resolveDunnAdminScope(req, res, selectedStoreIds);
  if (!scoped) return;
  try {
    const settings = await saveDunnDailyReportSettings({
      ...body,
      selectedStoreIds: scoped.storeIds,
    });
    void refreshDunnDailyReportScheduler("settings_saved");
    return res.status(200).json(settings);
  } catch (error) {
    if (error instanceof DunnDailyReportSettingsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

export async function putDunnReportStoreOptions(req: Request, res: Response) {
  const rows = (req.body as { stores?: unknown } | undefined)?.stores;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({
      error: "bad_request",
      detail: "stores must be a non-empty array",
    });
  }
  const parsed: Array<{
    storeIdNum: number;
    comp: boolean;
    reportGroup: DunnReportGroup | null;
    displayOrder: number | null;
  }> = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return res.status(400).json({ error: "bad_request" });
    }
    const value = raw as Record<string, unknown>;
    const storeIdNum = Number.parseInt(String(value.storeIdNum ?? ""), 10);
    const reportGroupRaw = String(value.reportGroup ?? "").trim();
    const reportGroup = reportGroupRaw
      ? (reportGroupRaw as DunnReportGroup)
      : null;
    const displayOrder =
      value.displayOrder == null || value.displayOrder === ""
        ? null
        : Number.parseInt(String(value.displayOrder), 10);
    if (
      !Number.isFinite(storeIdNum) ||
      storeIdNum <= 0 ||
      typeof value.comp !== "boolean" ||
      (reportGroup != null && !DUNN_REPORT_GROUPS.includes(reportGroup)) ||
      (reportGroup != null &&
        (displayOrder == null ||
          !Number.isFinite(displayOrder) ||
          displayOrder <= 0))
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail: `invalid report options for Dunn store ${storeIdNum || "unknown"}`,
      });
    }
    parsed.push({
      storeIdNum,
      comp: value.comp,
      reportGroup,
      displayOrder,
    });
  }
  const scoped = await resolveDunnAdminScope(
    req,
    res,
    parsed.map((row) => row.storeIdNum),
  );
  if (!scoped) return;
  try {
    const updatedCount = await saveDunnDailyReportStoreOptions(parsed);
    const allowed = new Set(scoped.storeIds);
    const stores = (await listDunnDailyReportStores()).filter((store) =>
      allowed.has(store.storeIdNum),
    );
    return res.status(200).json({ ok: true, updatedCount, stores });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}

export async function getDunnReportReadiness(req: Request, res: Response) {
  const asOf = requireAsOf(req.query.asOf, res);
  if (!asOf) return;
  const rawStoreIds =
    typeof req.query.storeIds === "string"
      ? req.query.storeIds.split(",")
      : req.query.storeIds;
  const scoped = await resolveReportStoreIds(req, res, rawStoreIds);
  if (!scoped) return;
  try {
    return res
      .status(200)
      .json(await getDunnDailyReportReadiness(asOf, scoped.storeIds));
  } catch (error) {
    return reportError(res, error);
  }
}

async function downloadReport(
  req: Request,
  res: Response,
  kind: "sales" | "traffic",
) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const asOf = requireAsOf(body.asOf, res);
  if (!asOf) return;
  const scoped = await resolveReportStoreIds(req, res, body.storeIds);
  if (!scoped) return;
  try {
    const report =
      kind === "traffic"
        ? await buildDunnDailyTrafficReport(asOf, scoped.storeIds)
        : await buildDunnDailySalesReport(asOf, scoped.storeIds);
    const pdf = await generateDailyFlashPdf(report, {
      title:
        kind === "traffic"
          ? "Dunn Brothers Daily Traffic Report"
          : "Dunn Brothers Daily Sales Report",
      valueFormat: kind === "traffic" ? "integer" : "currency",
      systemSummaryMode: "full",
      hideEmptyStoreSections: true,
      storeGroupMode: "label",
      singlePage: true,
      hierarchyMode: "dunn-reference",
    });
    const filename = `Dunn_Brothers_Daily_${kind === "traffic" ? "Traffic" : "Sales"}_Report_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdf.length);
    return res.send(pdf);
  } catch (error) {
    return reportError(res, error);
  }
}

export function downloadDunnSalesReport(req: Request, res: Response) {
  return downloadReport(req, res, "sales");
}

export function downloadDunnTrafficReport(req: Request, res: Response) {
  return downloadReport(req, res, "traffic");
}

export async function downloadDunnWtdReport(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const asOf = requireAsOf(body.asOf, res);
  if (!asOf) return;
  const scoped = await resolveReportStoreIds(req, res, body.storeIds);
  if (!scoped) return;
  try {
    const report = await buildDunnWtdSummaryReport(asOf, scoped.storeIds);
    const pdf = await generateDunnWtdSummaryPdf(report);
    const filename = `Dunn_Brothers_WTD_Summary_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdf.length);
    return res.send(pdf);
  } catch (error) {
    return reportError(res, error);
  }
}

export async function downloadDunnDailyComparisonReport(
  req: Request,
  res: Response,
) {
  const canDeliver = createAccessDeliveryGuard(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const asOf = requireAsOf(body.asOf, res);
  if (!asOf) return;
  const scoped = await resolveReportStoreIds(req, res, body.storeIds);
  if (!scoped) return;
  try {
    const report = await buildDunnDailyComparisonReport(asOf, scoped.storeIds);
    const pdf = await generateDunnDailyComparisonPdf(report);
    const filename = `Dunn_Brothers_Daily_Comparison_${asOf}.pdf`;
    if (!(await canDeliver(res))) return;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", pdf.length);
    return res.send(pdf);
  } catch (error) {
    return reportError(res, error);
  }
}

export async function sendDunnReportManually(req: Request, res: Response) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const asOf = requireAsOf(body.asOf, res);
  if (!asOf) return;
  const scoped = await resolveReportStoreIds(req, res, body.storeIds);
  if (!scoped) return;
  try {
    return res.status(200).json(
      await sendDunnDailyReportManually({
        asOf,
        requestedByUserId: auditUser(req, scoped.authz.user).id,
        storeIds: scoped.storeIds,
        recipient:
          typeof body.recipient === "string"
            ? body.recipient.trim()
            : undefined,
      }),
    );
  } catch (error) {
    if (error instanceof DunnDailyReportDeliveryError) {
      return res.status(error.statusCode).json({
        error: "manual_send_failed",
        detail: error.message,
      });
    }
    return reportError(res, error);
  }
}

export async function getDunnReportRuns(req: Request, res: Response) {
  const scoped = await resolveDunnAdminScope(req, res);
  if (!scoped) return;
  const rawLimit = Number.parseInt(String(req.query.limit ?? "10"), 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(100, rawLimit))
    : 10;
  try {
    return res.status(200).json({
      runs: await listDunnDailyReportRuns(limit),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return res.status(500).json({ error: "internal_error", detail });
  }
}
