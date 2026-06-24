import {
  createReportDeliveryRun,
  getReportDeliveryConfig,
  listReportDeliveryRuns,
  updateReportDeliveryRunStatus,
} from "../../repositories/reportDelivery.repo";
import {
  DEFAULT_RUSTY_PLUM_EMAIL_BODY,
  DEFAULT_RUSTY_PLUM_EMAIL_SUBJECT,
} from "./rustyPlumSettings.service";
import { generateDailyFlashPdf } from "../reports/dailyFlash.template";
import {
  buildRustyPlumHybridDailyFlashData,
  buildRustyPlumHybridDailyTrafficFlashData,
} from "../reports/rustyPlumDailyFlashHybrid.service";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";
import nodemailer from "nodemailer";

const BRAND_KEY = "rusty_taco";
const REPORT_KEY = "plum_daily_sales";
const DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const MIN_SCHEDULER_REFRESH_INTERVAL_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

type PdfAttachment = {
  pdfBuffer: Buffer;
  filename: string;
};

export class RustyPlumManualSendError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "RustyPlumManualSendError";
    this.statusCode = statusCode;
  }
}

export type RustyPlumReportRun = {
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

function normalizeRecipient(raw: unknown): string | null {
  const email = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RustyPlumManualSendError(`invalid recipient email: ${email}`);
  }
  return email;
}

function renderEmailTemplate(input: {
  template: string | null | undefined;
  fallback: string;
  asOf: string;
  storeCount: number;
}): string {
  const template = String(input.template ?? "").trim() || input.fallback;
  const replacements: Record<string, string> = {
    asOf: input.asOf,
    reportDate: input.asOf,
    storeCount: String(input.storeCount),
    brandName: "Rusty Taco",
  };
  return template.replace(
    /\{(asOf|reportDate|storeCount|brandName)\}/g,
    (_match, key: string) => replacements[key] ?? "",
  );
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

async function sendSesSmtpPdf(input: {
  recipients: string[];
  subject: string;
  bodyText: string;
  pdfBuffer: Buffer;
  filename: string;
  attachments?: PdfAttachment[];
}): Promise<string | null> {
  const host =
    String(process.env.SES_SMTP_HOST ?? "").trim() ||
    "email-smtp.us-west-2.amazonaws.com";
  const port = Number.parseInt(String(process.env.SES_SMTP_PORT ?? "587"), 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new RustyPlumManualSendError("invalid SES_SMTP_PORT", 500);
  }

  const username = envRequired("SES_SMTP_USERNAME");
  const password = envRequired("SES_SMTP_PASSWORD");
  const from =
    String(process.env.SES_SMTP_FROM ?? "").trim() ||
    "Dashboard360 <noreply@dashboard360.cloud>";
  const timeoutMs = Number.parseInt(
    String(process.env.SES_SMTP_TIMEOUT_MS ?? "60000"),
    10,
  );
  const attachments = [
    { pdfBuffer: input.pdfBuffer, filename: input.filename },
    ...(input.attachments ?? []),
  ];

  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60_000;
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: {
      user: username,
      pass: password,
    },
    connectionTimeout: effectiveTimeoutMs,
    greetingTimeout: effectiveTimeoutMs,
    socketTimeout: effectiveTimeoutMs,
  });

  try {
    const info = await transporter.sendMail({
      from,
      to: input.recipients,
      subject: input.subject,
      text: input.bodyText,
      attachments: attachments.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.pdfBuffer,
        contentType: "application/pdf",
      })),
    });
    return String(info.messageId ?? "").trim() || null;
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "unknown SMTP error";
    throw new RustyPlumManualSendError(`SES SMTP send failed: ${detail}`, 502);
  }
}

export async function sendRustyPlumManualReportEmail(input: {
  asOf: string;
  requestedByUserId: number | null;
  storeIds?: number[];
  recipient?: string;
}): Promise<{
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filename: string;
  filenames: string[];
  providerMessageId: string | null;
}> {
  return dispatchRustyPlumReportEmail({
    asOf: input.asOf,
    requestedByUserId: input.requestedByUserId,
    storeIds: input.storeIds,
    recipient: input.recipient,
    triggerType: "manual",
    enforceManualEnabled: true,
  });
}

export async function sendRustyPlumScheduledReportEmail(input: {
  asOf: string;
}): Promise<{
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filename: string;
  filenames: string[];
  providerMessageId: string | null;
}> {
  return dispatchRustyPlumReportEmail({
    asOf: input.asOf,
    requestedByUserId: null,
    triggerType: "scheduled",
    enforceManualEnabled: false,
  });
}

async function dispatchRustyPlumReportEmail(input: {
  asOf: string;
  requestedByUserId: number | null;
  storeIds?: number[];
  recipient?: string;
  triggerType: "manual" | "scheduled";
  enforceManualEnabled: boolean;
}): Promise<{
  ok: true;
  runId: number;
  recipients: string[];
  storeIds: number[];
  filename: string;
  filenames: string[];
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
  if (input.enforceManualEnabled && !configured.config.manual_send_enabled) {
    throw new RustyPlumManualSendError(
      "Manual send is disabled for this dashboard configuration.",
      400,
    );
  }

  const oneOffRecipient = normalizeRecipient(input.recipient);
  const recipients = oneOffRecipient
    ? [oneOffRecipient]
    : [...new Set(configured.recipients.map((x) => x.trim()))]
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
    triggerType: input.triggerType,
    requestedByUserId: input.requestedByUserId,
    asOfDate: input.asOf,
  });

  try {
    await updateReportDeliveryRunStatus({ runId, status: "running" });

    const [dailyFlashData, trafficFlashData] = await Promise.all([
      buildRustyPlumHybridDailyFlashData(input.asOf, effectiveStoreIds),
      buildRustyPlumHybridDailyTrafficFlashData(input.asOf, effectiveStoreIds),
    ]);
    const [pdfBuffer, trafficPdfBuffer] = await Promise.all([
      generateDailyFlashPdf(dailyFlashData),
      generateDailyFlashPdf(trafficFlashData, {
        title: "Rusty Taco Daily Traffic Report",
        valueFormat: "integer",
      }),
    ]);
    const filename = `Rusty_Taco_Daily_Sales_Report_${input.asOf}.pdf`;
    const trafficFilename = `Rusty_Taco_Daily_Traffic_Report_${input.asOf}.pdf`;
    const subject = renderEmailTemplate({
      template: configured.config.email_subject_template,
      fallback: DEFAULT_RUSTY_PLUM_EMAIL_SUBJECT,
      asOf: input.asOf,
      storeCount: effectiveStoreIds.length,
    }).slice(0, 200);
    const bodyText = renderEmailTemplate({
      template: configured.config.email_body_template,
      fallback: DEFAULT_RUSTY_PLUM_EMAIL_BODY,
      asOf: input.asOf,
      storeCount: effectiveStoreIds.length,
    });
    const providerMessageId = await sendSesSmtpPdf({
      recipients,
      subject,
      bodyText,
      pdfBuffer,
      filename,
      attachments: [
        {
          pdfBuffer: trafficPdfBuffer,
          filename: trafficFilename,
        },
      ],
    });

    await updateReportDeliveryRunStatus({ runId, status: "succeeded" });
    return {
      ok: true,
      runId,
      recipients,
      storeIds: effectiveStoreIds,
      filename,
      filenames: [filename, trafficFilename],
      providerMessageId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    await updateReportDeliveryRunStatus({
      runId,
      status: "failed",
      errorText: message.slice(0, 4000),
    });
    await sendRustyFailureAlert({
      source: "rusty_report_email_failed",
      summary: "Rusty daily sales report email failed",
      detail: message,
      metadata: {
        runId,
        triggerType: input.triggerType,
        asOf: input.asOf,
        recipientCount: recipients.length,
        storeCount: effectiveStoreIds.length,
      },
      dedupeKey: `rusty_report_email_failed:${runId}:${input.asOf}`,
    });
    throw error;
  }
}

export async function listRustyPlumReportRuns(
  limit: number,
): Promise<RustyPlumReportRun[]> {
  const rows = await listReportDeliveryRuns(BRAND_KEY, REPORT_KEY, limit);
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

function parseCronToken(
  token: string,
  min: number,
  max: number,
): number | null {
  if (token === "*") return null;
  const n = Number.parseInt(token, 10);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

type ParsedCron = {
  minute: number | null;
  hour: number | null;
  dom: number | null;
  month: number | null;
  dow: number | null;
  domWildcard: boolean;
  dowWildcard: boolean;
  rawParts: [string, string, string, string, string];
};

function parseCron(cron: string): ParsedCron | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];

  const minute = parseCronToken(minuteRaw, 0, 59);
  const hour = parseCronToken(hourRaw, 0, 23);
  const dom = parseCronToken(domRaw, 1, 31);
  const month = parseCronToken(monthRaw, 1, 12);
  const dowRawParsed = parseCronToken(dowRaw, 0, 7);
  const dow = dowRawParsed === 7 ? 0 : dowRawParsed;

  if (minuteRaw !== "*" && minute == null) return null;
  if (hourRaw !== "*" && hour == null) return null;
  if (domRaw !== "*" && dom == null) return null;
  if (monthRaw !== "*" && month == null) return null;
  if (dowRaw !== "*" && dow == null) return null;

  return {
    minute,
    hour,
    dom,
    month,
    dow,
    domWildcard: domRaw === "*",
    dowWildcard: dowRaw === "*",
    rawParts: [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw],
  };
}

function cronDateMatches(
  cron: ParsedCron,
  nowParts: {
    month: number;
    day: number;
    weekday: number;
  },
): boolean {
  if (cron.month != null && nowParts.month !== cron.month) return false;
  if (!cron.domWildcard && !cron.dowWildcard) {
    return nowParts.day === cron.dom || nowParts.weekday === cron.dow;
  }
  if (!cron.domWildcard) {
    return nowParts.day === cron.dom;
  }
  if (!cron.dowWildcard) {
    return nowParts.weekday === cron.dow;
  }
  return true;
}

function isCronDue(
  cron: string,
  nowParts: {
    month: number;
    day: number;
    hour: number;
    minute: number;
    weekday: number;
  },
): boolean {
  const parsed = parseCron(cron);
  if (!parsed) return false;

  if (parsed.minute != null && nowParts.minute !== parsed.minute) return false;
  if (parsed.hour != null && nowParts.hour !== parsed.hour) return false;
  return cronDateMatches(parsed, nowParts);
}

function formatLocalTick(parts: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(
    2,
    "0",
  )}:${String(parts.minute).padStart(2, "0")} (dow=${parts.weekday})`;
}

function minutesUntilNextCronRun(
  cronText: string,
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
  const parsed = parseCron(cronText);
  if (!parsed) return null;
  // We generate cron with fixed hour/minute; if wildcard appears, skip estimate.
  if (parsed.minute == null || parsed.hour == null) return null;

  const nowMinuteOfDay = nowParts.hour * 60 + nowParts.minute;
  const targetMinuteOfDay = parsed.hour * 60 + parsed.minute;
  const start = new Date(
    Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day),
  );

  for (let dayOffset = 0; dayOffset <= 400; dayOffset += 1) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + dayOffset);
    const candidate = {
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      weekday: d.getUTCDay(),
    };
    if (!cronDateMatches(parsed, candidate)) continue;

    const delta = dayOffset * 24 * 60 + (targetMinuteOfDay - nowMinuteOfDay);
    if (delta < 0) continue;
    if (!includeCurrentMinute && delta === 0) continue;
    return delta;
  }
  return null;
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

function previousDateYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function buildScheduledMinuteKey(
  configId: number,
  parts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
  },
): string {
  const localToday = formatYmd(parts);
  return `${configId}:${localToday}:${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export async function runRustyPlumSchedulerTick(
  now = new Date(),
): Promise<void> {
  console.log(
    `[rusty/plum/scheduler] tick start now_utc=${now.toISOString()} checking_db=true`,
  );
  const cfg = await getReportDeliveryConfig(BRAND_KEY, REPORT_KEY);
  if (!cfg) {
    console.log("[rusty/plum/scheduler] tick skip reason=no_config");
    return;
  }

  const cron = String(cfg.config.schedule_cron ?? "").trim();
  const timezone = cfg.config.schedule_timezone || "America/Phoenix";

  console.log(
    `[rusty/plum/scheduler] tick config config_id=${cfg.config.id} active=${cfg.config.is_active} schedule_enabled=${cfg.config.schedule_enabled} cron="${cron}" timezone="${timezone}"`,
  );
  if (!cfg.config.is_active) {
    console.log("[rusty/plum/scheduler] tick skip reason=config_inactive");
    return;
  }
  if (!cfg.config.schedule_enabled) {
    console.log("[rusty/plum/scheduler] tick skip reason=schedule_disabled");
    return;
  }

  if (!cron) {
    console.log("[rusty/plum/scheduler] tick skip reason=missing_cron");
    return;
  }

  const nowParts = getNowPartsInTimezone(now, timezone);
  const dueNow = isCronDue(cron, nowParts);
  const nextRunInMin = minutesUntilNextCronRun(cron, nowParts);
  const nextRunText =
    nextRunInMin == null ? "unknown" : `${nextRunInMin} minute(s)`;
  console.log(
    `[rusty/plum/scheduler] tick evaluate local_now="${formatLocalTick(nowParts)}" due_now=${dueNow} next_run_in=${nextRunText}`,
  );
  if (!dueNow) {
    console.log("[rusty/plum/scheduler] tick skip reason=not_due");
    return;
  }

  const localToday = formatYmd(nowParts);
  const asOf = previousDateYmd(localToday);
  const minuteKey = buildScheduledMinuteKey(cfg.config.id, nowParts);
  if (lastScheduledMinuteKey === minuteKey) {
    console.log(
      `[rusty/plum/scheduler] tick skip reason=already_triggered_this_minute minute_key=${minuteKey}`,
    );
    return;
  }
  lastScheduledMinuteKey = minuteKey;
  console.log(
    `[rusty/plum/scheduler] tick due local_today=${localToday} as_of=${asOf} minute_key=${minuteKey}`,
  );
  console.log(
    `[rusty/plum/scheduler] run start trigger=scheduled config_id=${cfg.config.id} as_of=${asOf}`,
  );
  const result = await sendRustyPlumScheduledReportEmail({ asOf });
  console.log(
    `[rusty/plum/scheduler] run success run_id=${result.runId} as_of=${asOf} recipients=${result.recipients.length} stores=${result.storeIds.length}`,
  );
}

let schedulerRefreshTimer: NodeJS.Timeout | null = null;
let schedulerDueTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;
let schedulerRefreshRunning = false;
let schedulerPendingRefreshReason: string | null = null;
let lastScheduledMinuteKey: string | null = null;

function isRustyPlumSchedulerEnabled(): boolean {
  const enabledRaw = String(process.env.RUSTY_PLUM_SCHEDULER_ENABLED ?? "true")
    .trim()
    .toLowerCase();
  return enabledRaw !== "false" && enabledRaw !== "0";
}

function schedulerRefreshIntervalMs(): number {
  const intervalMsRaw = Number.parseInt(
    String(
      process.env.RUSTY_PLUM_SCHEDULER_INTERVAL_MS ??
        DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS,
    ),
    10,
  );
  return Number.isFinite(intervalMsRaw) &&
    intervalMsRaw >= MIN_SCHEDULER_REFRESH_INTERVAL_MS
    ? intervalMsRaw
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
  console.error(`[rusty/plum/scheduler] ${context} failed:`, detail);
  await sendRustyFailureAlert({
    source: `rusty_report_email_scheduler_${context}`,
    summary: "Rusty report scheduler failed",
    detail,
    dedupeKey: `rusty_report_email_scheduler_${context}:${detail}`,
  });
}

async function runScheduledDueTimer(): Promise<void> {
  schedulerDueTimer = null;
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    await runRustyPlumSchedulerTick();
  } catch (error) {
    await alertSchedulerFailure("due_timer", error);
  } finally {
    schedulerRunning = false;
    void refreshRustyPlumScheduler("post_due_timer");
  }
}

export async function refreshRustyPlumScheduler(
  reason = "manual",
): Promise<void> {
  if (schedulerRefreshRunning) {
    schedulerPendingRefreshReason = reason;
    return;
  }
  schedulerRefreshRunning = true;

  try {
    if (!isRustyPlumSchedulerEnabled()) {
      clearSchedulerDueTimer();
      console.log("[rusty/plum/scheduler] refresh skip reason=disabled_by_env");
      return;
    }

    const now = new Date();
    console.log(
      `[rusty/plum/scheduler] refresh start reason=${reason} now_utc=${now.toISOString()} checking_db=true`,
    );

    const cfg = await getReportDeliveryConfig(BRAND_KEY, REPORT_KEY);
    clearSchedulerDueTimer();
    if (!cfg) {
      console.log("[rusty/plum/scheduler] refresh skip reason=no_config");
      return;
    }

    const cron = String(cfg.config.schedule_cron ?? "").trim();
    const timezone = cfg.config.schedule_timezone || "America/Phoenix";
    console.log(
      `[rusty/plum/scheduler] refresh config config_id=${cfg.config.id} active=${cfg.config.is_active} schedule_enabled=${cfg.config.schedule_enabled} cron="${cron}" timezone="${timezone}"`,
    );

    if (!cfg.config.is_active) {
      console.log("[rusty/plum/scheduler] refresh skip reason=config_inactive");
      return;
    }
    if (!cfg.config.schedule_enabled) {
      console.log(
        "[rusty/plum/scheduler] refresh skip reason=schedule_disabled",
      );
      return;
    }
    if (!cron) {
      console.log("[rusty/plum/scheduler] refresh skip reason=missing_cron");
      return;
    }

    const nowParts = getNowPartsInTimezone(now, timezone);
    const currentMinuteKey = buildScheduledMinuteKey(cfg.config.id, nowParts);
    const includeCurrentMinute = lastScheduledMinuteKey !== currentMinuteKey;
    const nextRunInMin = minutesUntilNextCronRun(
      cron,
      nowParts,
      includeCurrentMinute,
    );
    if (nextRunInMin == null) {
      console.log("[rusty/plum/scheduler] refresh skip reason=no_next_run");
      return;
    }

    const exactDelayMs = nextRunInMin * 60_000;
    const delayMs = Math.min(exactDelayMs, MAX_TIMEOUT_MS);
    const fireAt = new Date(now.getTime() + exactDelayMs).toISOString();
    schedulerDueTimer = setTimeout(() => {
      if (exactDelayMs > MAX_TIMEOUT_MS) {
        void refreshRustyPlumScheduler("long_delay_refresh");
        return;
      }
      void runScheduledDueTimer();
    }, delayMs);

    console.log(
      `[rusty/plum/scheduler] next run scheduled in ${nextRunInMin} minute(s) fire_at_approx_utc=${fireAt}`,
    );
  } catch (error) {
    await alertSchedulerFailure("refresh", error);
  } finally {
    schedulerRefreshRunning = false;
    const pendingReason = schedulerPendingRefreshReason;
    schedulerPendingRefreshReason = null;
    if (pendingReason) {
      void refreshRustyPlumScheduler(pendingReason);
    }
  }
}

export function startRustyPlumScheduler(): void {
  if (schedulerRefreshTimer) return;
  const enabled = isRustyPlumSchedulerEnabled();
  if (!enabled) {
    console.log("[rusty/plum/scheduler] disabled by env");
    return;
  }

  const intervalMs = schedulerRefreshIntervalMs();
  schedulerRefreshTimer = setInterval(() => {
    void refreshRustyPlumScheduler("periodic_refresh");
  }, intervalMs);

  console.log(
    `[rusty/plum/scheduler] started (refresh_interval=${intervalMs}ms, enabled=${enabled})`,
  );
  void refreshRustyPlumScheduler("initial");
}

export function stopRustyPlumScheduler(): void {
  if (schedulerRefreshTimer) {
    clearInterval(schedulerRefreshTimer);
    schedulerRefreshTimer = null;
  }
  clearSchedulerDueTimer();
  schedulerRunning = false;
  schedulerRefreshRunning = false;
  schedulerPendingRefreshReason = null;
}
