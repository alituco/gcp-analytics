import {
  createReportDeliveryRun,
  getReportDeliveryConfig,
  updateReportDeliveryRunStatus,
} from "../../repositories/reportDelivery.repo";
import { generateDailyFlashPdf } from "../reports/dailyFlash.template";
import { buildRustyPlumHybridDailyFlashData } from "../reports/rustyPlumDailyFlashHybrid.service";

const BRAND_KEY = "rusty_taco";
const REPORT_KEY = "plum_daily_sales";

export class RustyPlumManualSendError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "RustyPlumManualSendError";
    this.statusCode = statusCode;
  }
}

function assertYmd(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RustyPlumManualSendError(
      "invalid asOf format (use YYYY-MM-DD)",
      400,
    );
  }
}

function normalizeStoreIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  for (const value of raw) {
    const n = Number.parseInt(String(value), 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

function envRequired(name: string): string {
  const value = String(process.env[name] ?? "").trim();
  if (!value) {
    throw new RustyPlumManualSendError(
      `missing required env var: ${name}`,
      500,
    );
  }
  return value;
}

async function sendMailgunPdf(input: {
  recipients: string[];
  asOf: string;
  pdfBuffer: Buffer;
  filename: string;
  storeCount: number;
}): Promise<string | null> {
  const apiKey = envRequired("MAILGUN_API_KEY");
  const domain = envRequired("MAILGUN_DOMAIN");
  const from = envRequired("MAILGUN_FROM");
  const baseUrl =
    String(process.env.MAILGUN_BASE_URL ?? "").trim() ||
    "https://api.mailgun.net";
  const timeoutMs = Number.parseInt(
    String(process.env.MAILGUN_TIMEOUT_MS ?? "60000"),
    10,
  );

  const url = `${baseUrl.replace(/\/+$/u, "")}/v3/${encodeURIComponent(
    domain,
  )}/messages`;
  const form = new FormData();
  form.append("from", from);
  form.append("to", input.recipients.join(","));
  form.append("subject", `Rusty Taco Daily Flash PDF (${input.asOf})`);
  form.append(
    "text",
    `Attached is the Rusty Taco Daily Flash PDF for ${input.asOf}. Stores included: ${input.storeCount}.`,
  );
  form.append(
    "attachment",
    new Blob([new Uint8Array(input.pdfBuffer)], {
      type: "application/pdf",
    }),
    input.filename,
  );

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`,
    },
    body: form,
    signal: AbortSignal.timeout(
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60_000,
    ),
  });

  const bodyText = await response.text().catch(() => "");
  if (!response.ok) {
    throw new RustyPlumManualSendError(
      `mailgun send failed: ${response.status} ${bodyText || response.statusText}`,
      502,
    );
  }

  try {
    const parsed = JSON.parse(bodyText) as { id?: unknown };
    return typeof parsed.id === "string" ? parsed.id : null;
  } catch {
    return null;
  }
}

export async function sendRustyPlumManualReportEmail(input: {
  asOf: string;
  requestedByUserId: number | null;
  storeIds?: number[];
}): Promise<{
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filename: string;
  providerMessageId: string | null;
}> {
  assertYmd(input.asOf);

  const configured = await getReportDeliveryConfig(BRAND_KEY, REPORT_KEY);
  if (!configured) {
    throw new RustyPlumManualSendError(
      "No Rusty Plum settings found. Save dashboard settings first.",
      400,
    );
  }
  if (!configured.config.manual_send_enabled) {
    throw new RustyPlumManualSendError(
      "Manual send is disabled for this dashboard configuration.",
      400,
    );
  }

  const recipients = [...new Set(configured.recipients.map((x) => x.trim()))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  if (recipients.length === 0) {
    throw new RustyPlumManualSendError(
      "No recipients configured. Add at least one recipient in settings.",
      400,
    );
  }

  const explicitStoreIds = normalizeStoreIds(input.storeIds);
  const effectiveStoreIds =
    explicitStoreIds.length > 0
      ? explicitStoreIds
      : normalizeStoreIds(configured.selectedStoreIds);
  if (effectiveStoreIds.length === 0) {
    throw new RustyPlumManualSendError(
      "Store filter resolves to zero stores. Select at least one store in settings.",
      400,
    );
  }

  const runId = await createReportDeliveryRun({
    configId: configured.config.id,
    triggerType: "manual",
    requestedByUserId: input.requestedByUserId,
    asOfDate: input.asOf,
  });

  try {
    await updateReportDeliveryRunStatus({ runId, status: "running" });

    const data = await buildRustyPlumHybridDailyFlashData(
      input.asOf,
      effectiveStoreIds,
    );
    const pdfBuffer = await generateDailyFlashPdf(data);
    const filename = `Rusty_Taco_Daily_Flash_Plumbased_${input.asOf}.pdf`;
    const providerMessageId = await sendMailgunPdf({
      recipients,
      asOf: input.asOf,
      pdfBuffer,
      filename,
      storeCount: effectiveStoreIds.length,
    });

    await updateReportDeliveryRunStatus({ runId, status: "succeeded" });
    return {
      ok: true,
      runId,
      recipients,
      storeIds: effectiveStoreIds,
      filename,
      providerMessageId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    await updateReportDeliveryRunStatus({
      runId,
      status: "failed",
      errorText: message.slice(0, 4000),
    });
    throw error;
  }
}
