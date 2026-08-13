import {
  createReportDeliveryRun,
  getReportDeliveryConfig,
  listReportDeliveryRuns,
  updateReportDeliveryRunStatus,
} from "../../repositories/reportDelivery.repo";
import { generateDailyFlashPdf } from "../reports/dailyFlash.template";
import {
  generateDunnDailyComparisonPdf,
  generateDunnWtdSummaryPdf,
} from "../reports/dunnWtdSummary.template";
import {
  buildDunnDailyReportPair,
  DunnDailyReportCoverageError,
} from "../reports/dunnDailyFlash.service";
import { sendSesSmtpEmail } from "../email/sesSmtp.service";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import {
  DEFAULT_DUNN_REPORT_EMAIL_BODY,
  DEFAULT_DUNN_REPORT_EMAIL_SUBJECT,
  DUNN_BRAND_KEY,
  DUNN_DAILY_REPORT_KEY,
  resolveDunnReportEmailBodyTemplate,
} from "./dunnDailyReportSettings.service";

export type DunnDailyReportRun = {
  id: number;
  triggerType: "manual" | "scheduled";
  asOfDate: string;
  status: "queued" | "running" | "succeeded" | "failed";
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export class DunnDailyReportDeliveryError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "DunnDailyReportDeliveryError";
    this.statusCode = statusCode;
  }
}

function assertYmd(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new DunnDailyReportDeliveryError(
      "invalid asOf format (use YYYY-MM-DD)",
    );
  }
}

function storeIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const values = new Set<number>();
  for (const value of raw) {
    const parsed = Number.parseInt(String(value), 10);
    if (Number.isFinite(parsed) && parsed > 0) values.add(parsed);
  }
  return [...values].sort((a, b) => a - b);
}

function recipient(raw: unknown): string | null {
  const email = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new DunnDailyReportDeliveryError(`invalid recipient email: ${email}`);
  }
  return email;
}

function renderTemplate(input: {
  template: string | null;
  fallback: string;
  asOf: string;
  storeCount: number;
}): string {
  const template = input.template?.trim() || input.fallback;
  const values: Record<string, string> = {
    asOf: input.asOf,
    reportDate: input.asOf,
    storeCount: String(input.storeCount),
    brandName: "Dunn Brothers",
  };
  return template.replace(
    /\{(asOf|reportDate|storeCount|brandName)\}/g,
    (_match, key: string) => values[key] ?? "",
  );
}

async function dispatch(input: {
  asOf: string;
  requestedByUserId: number | null;
  requestedStoreIds?: number[];
  oneOffRecipient?: string;
  triggerType: "manual" | "scheduled";
  enforceManualEnabled: boolean;
}): Promise<{
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filenames: string[];
  providerMessageId: string | null;
}> {
  assertYmd(input.asOf);
  const configured = await getReportDeliveryConfig(
    DUNN_BRAND_KEY,
    DUNN_DAILY_REPORT_KEY,
  );
  if (!configured) {
    throw new DunnDailyReportDeliveryError(
      "No Dunn report settings found. Apply the Dunn report migration first.",
    );
  }
  if (input.enforceManualEnabled && !configured.config.manual_send_enabled) {
    throw new DunnDailyReportDeliveryError(
      "Manual report sending is disabled.",
    );
  }

  const oneOff = recipient(input.oneOffRecipient);
  const recipients = oneOff
    ? [oneOff]
    : [
        ...new Set(
          configured.recipients.map((email) => email.trim().toLowerCase()),
        ),
      ]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
  if (recipients.length === 0) {
    throw new DunnDailyReportDeliveryError(
      "No recipients configured. Add at least one recipient.",
    );
  }

  const explicitStoreIds = storeIds(input.requestedStoreIds);
  const effectiveStoreIds =
    explicitStoreIds.length > 0
      ? explicitStoreIds
      : storeIds(configured.selectedStoreIds);
  if (effectiveStoreIds.length === 0) {
    throw new DunnDailyReportDeliveryError(
      "The Dunn report checklist has no selected stores.",
    );
  }

  const runId = await createReportDeliveryRun({
    configId: configured.config.id,
    triggerType: input.triggerType,
    requestedByUserId: input.requestedByUserId,
    asOfDate: input.asOf,
  });

  try {
    await updateReportDeliveryRunStatus({ runId, status: "running" });
    const reports = await buildDunnDailyReportPair(
      input.asOf,
      effectiveStoreIds,
    );
    const [salesPdf, trafficPdf, dailyComparisonPdf, wtdPdf] =
      await Promise.all([
        generateDailyFlashPdf(reports.sales, {
          title: "Dunn Brothers Daily Sales Report",
          systemSummaryMode: "full",
          hideEmptyStoreSections: true,
          storeGroupMode: "label",
          singlePage: true,
          hierarchyMode: "dunn-reference",
        }),
        generateDailyFlashPdf(reports.traffic, {
          title: "Dunn Brothers Daily Traffic Report",
          valueFormat: "integer",
          systemSummaryMode: "full",
          hideEmptyStoreSections: true,
          storeGroupMode: "label",
          singlePage: true,
          hierarchyMode: "dunn-reference",
        }),
        generateDunnDailyComparisonPdf(reports.dailyComparison),
        generateDunnWtdSummaryPdf(reports.wtd),
      ]);
    const filenames = [
      `Dunn_Brothers_Daily_Sales_Report_${input.asOf}.pdf`,
      `Dunn_Brothers_Daily_Traffic_Report_${input.asOf}.pdf`,
      `Dunn_Brothers_Daily_Comparison_${input.asOf}.pdf`,
      `Dunn_Brothers_WTD_Summary_${input.asOf}.pdf`,
    ];
    const subject = renderTemplate({
      template: configured.config.email_subject_template,
      fallback: DEFAULT_DUNN_REPORT_EMAIL_SUBJECT,
      asOf: input.asOf,
      storeCount: effectiveStoreIds.length,
    }).slice(0, 200);
    const body = renderTemplate({
      template: resolveDunnReportEmailBodyTemplate(
        configured.config.email_body_template,
      ),
      fallback: DEFAULT_DUNN_REPORT_EMAIL_BODY,
      asOf: input.asOf,
      storeCount: effectiveStoreIds.length,
    });
    const providerMessageId = await sendSesSmtpEmail({
      recipients,
      subject,
      text: body,
      attachments: [
        {
          filename: filenames[0],
          content: salesPdf,
          contentType: "application/pdf",
        },
        {
          filename: filenames[1],
          content: trafficPdf,
          contentType: "application/pdf",
        },
        {
          filename: filenames[2],
          content: dailyComparisonPdf,
          contentType: "application/pdf",
        },
        {
          filename: filenames[3],
          content: wtdPdf,
          contentType: "application/pdf",
        },
      ],
    });

    await updateReportDeliveryRunStatus({ runId, status: "succeeded" });
    return {
      ok: true,
      runId,
      recipients,
      storeIds: effectiveStoreIds,
      filenames,
      providerMessageId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    await updateReportDeliveryRunStatus({
      runId,
      status: "failed",
      errorText: message.slice(0, 4000),
    });
    await sendPlumFailureAlert({
      brandKey: DUNN_BRAND_KEY,
      source: "dunn_daily_report_email_failed",
      summary: "Dunn daily report email failed",
      detail: message,
      metadata: {
        runId,
        triggerType: input.triggerType,
        asOf: input.asOf,
        recipientCount: recipients.length,
        storeCount: effectiveStoreIds.length,
      },
      dedupeKey: `dunn_daily_report_email_failed:${runId}:${input.asOf}`,
    });
    if (error instanceof DunnDailyReportCoverageError) {
      throw new DunnDailyReportDeliveryError(error.message, 409);
    }
    throw error;
  }
}

export function sendDunnDailyReportManually(input: {
  asOf: string;
  requestedByUserId: number;
  storeIds?: number[];
  recipient?: string;
}) {
  return dispatch({
    asOf: input.asOf,
    requestedByUserId: input.requestedByUserId,
    requestedStoreIds: input.storeIds,
    oneOffRecipient: input.recipient,
    triggerType: "manual",
    enforceManualEnabled: true,
  });
}

export function sendDunnDailyReportOnSchedule(asOf: string) {
  return dispatch({
    asOf,
    requestedByUserId: null,
    triggerType: "scheduled",
    enforceManualEnabled: false,
  });
}

export async function listDunnDailyReportRuns(
  limit: number,
): Promise<DunnDailyReportRun[]> {
  const rows = await listReportDeliveryRuns(
    DUNN_BRAND_KEY,
    DUNN_DAILY_REPORT_KEY,
    limit,
  );
  return rows.map((row) => ({
    id: row.id,
    triggerType: row.trigger_type,
    asOfDate: row.as_of_date,
    status: row.status,
    errorText: row.error_text,
    requestedByEmail: row.requested_by_email,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString?.() ?? null,
    finishedAt: row.finished_at?.toISOString?.() ?? null,
  }));
}
