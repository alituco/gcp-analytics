import {
  getReportDeliveryConfig,
  upsertReportDeliveryConfig,
  type UpsertReportDeliveryConfigInput,
} from "../../repositories/reportDelivery.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

export const DUNN_BRAND_KEY = "dunn_brothers";
export const DUNN_DAILY_REPORT_KEY = "plum_daily_sales";
export const DEFAULT_DUNN_REPORT_EMAIL_SUBJECT =
  "Dunn Brothers Daily Sales Reports ({asOf})";
export const DEFAULT_DUNN_REPORT_EMAIL_BODY =
  "Attached are the Dunn Brothers Daily Sales, Traffic, Daily Comparison, and WTD Summary reports for {asOf}. Stores included: {storeCount}.";
const LEGACY_DEFAULT_DUNN_REPORT_EMAIL_BODY =
  "Attached are the Dunn Brothers Daily Sales and Traffic reports for {asOf}. Stores included: {storeCount}.";
const WTD_DEFAULT_DUNN_REPORT_EMAIL_BODY =
  "Attached are the Dunn Brothers Daily Sales, Traffic, and WTD Summary reports for {asOf}. Stores included: {storeCount}.";

export function resolveDunnReportEmailBodyTemplate(
  value: string | null | undefined,
): string {
  const normalized = value?.trim();
  if (
    !normalized ||
    normalized === LEGACY_DEFAULT_DUNN_REPORT_EMAIL_BODY ||
    normalized === WTD_DEFAULT_DUNN_REPORT_EMAIL_BODY
  ) {
    return DEFAULT_DUNN_REPORT_EMAIL_BODY;
  }
  return normalized;
}

export type DunnReportScheduleFrequency = "daily" | "weekly" | "monthly";

export type DunnDailyReportSettings = {
  brandKey: string;
  reportKey: string;
  storeMode: "include";
  selectedStoreIds: number[];
  recipients: string[];
  schedule: {
    enabled: boolean;
    frequency: DunnReportScheduleFrequency;
    dayOfWeek: number | null;
    dayOfMonth: number | null;
    timeLocal: string;
    timezone: string;
    manualSendEnabled: boolean;
  };
  emailTemplate: {
    subject: string;
    body: string;
  };
  updatedAt: string | null;
};

export class DunnDailyReportSettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunnDailyReportSettingsValidationError";
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function defaults(): DunnDailyReportSettings {
  return {
    brandKey: DUNN_BRAND_KEY,
    reportKey: DUNN_DAILY_REPORT_KEY,
    storeMode: "include",
    selectedStoreIds: [],
    recipients: ["aaltaraif@galacapitalpartners.com"],
    schedule: {
      enabled: false,
      frequency: "daily",
      dayOfWeek: null,
      dayOfMonth: null,
      timeLocal: "03:30",
      timezone: "America/Los_Angeles",
      manualSendEnabled: true,
    },
    emailTemplate: {
      subject: DEFAULT_DUNN_REPORT_EMAIL_SUBJECT,
      body: DEFAULT_DUNN_REPORT_EMAIL_BODY,
    },
    updatedAt: null,
  };
}

function positiveInts(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const values = new Set<number>();
  for (const value of raw) {
    const parsed = Number.parseInt(String(value), 10);
    if (Number.isFinite(parsed) && parsed > 0) values.add(parsed);
  }
  return [...values].sort((a, b) => a - b);
}

function recipients(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const values = new Set<string>();
  for (const value of raw) {
    const email = String(value ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) {
      throw new DunnDailyReportSettingsValidationError(
        `invalid recipient email: ${email}`,
      );
    }
    values.add(email);
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}

function asOptionalInteger(raw: unknown): number | null {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeSchedule(raw: unknown): DunnDailyReportSettings["schedule"] {
  const fallback = defaults().schedule;
  const value =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const frequencyRaw = String(value.frequency ?? fallback.frequency)
    .trim()
    .toLowerCase();
  const frequency: DunnReportScheduleFrequency =
    frequencyRaw === "weekly" || frequencyRaw === "monthly"
      ? frequencyRaw
      : "daily";
  const dayOfWeekRaw = asOptionalInteger(value.dayOfWeek);
  const dayOfMonthRaw = asOptionalInteger(value.dayOfMonth);
  const timeLocal = String(value.timeLocal ?? fallback.timeLocal).trim();
  if (!TIME_RE.test(timeLocal)) {
    throw new DunnDailyReportSettingsValidationError(
      "schedule time must use HH:MM",
    );
  }
  const timezone = String(value.timezone ?? fallback.timezone).trim();
  if (!timezone) {
    throw new DunnDailyReportSettingsValidationError(
      "schedule timezone is required",
    );
  }

  return {
    enabled:
      typeof value.enabled === "boolean" ? value.enabled : fallback.enabled,
    frequency,
    dayOfWeek:
      frequency === "weekly"
        ? dayOfWeekRaw != null && dayOfWeekRaw >= 0 && dayOfWeekRaw <= 6
          ? dayOfWeekRaw
          : 1
        : null,
    dayOfMonth:
      frequency === "monthly"
        ? dayOfMonthRaw != null && dayOfMonthRaw >= 1 && dayOfMonthRaw <= 31
          ? dayOfMonthRaw
          : 1
        : null,
    timeLocal,
    timezone,
    manualSendEnabled:
      typeof value.manualSendEnabled === "boolean"
        ? value.manualSendEnabled
        : fallback.manualSendEnabled,
  };
}

function normalizedText(
  raw: unknown,
  fallback: string,
  maxLength: number,
  label: string,
): string {
  const value = String(raw ?? "").trim() || fallback;
  if (value.length > maxLength) {
    throw new DunnDailyReportSettingsValidationError(
      `${label} must be ${maxLength} characters or fewer`,
    );
  }
  return value;
}

function buildCron(
  schedule: DunnDailyReportSettings["schedule"],
): string | null {
  if (!schedule.enabled) return null;
  const [hour, minute] = schedule.timeLocal.split(":").map(Number);
  if (schedule.frequency === "weekly") {
    return `${minute} ${hour} * * ${schedule.dayOfWeek ?? 1}`;
  }
  if (schedule.frequency === "monthly") {
    return `${minute} ${hour} ${schedule.dayOfMonth ?? 1} * *`;
  }
  return `${minute} ${hour} * * *`;
}

function parseCron(cron: string | null): {
  frequency: DunnReportScheduleFrequency;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timeLocal: string;
} | null {
  const parts = String(cron ?? "")
    .trim()
    .split(/\s+/);
  if (parts.length !== 5) return null;
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts;
  const minute = Number.parseInt(minuteRaw, 10);
  const hour = Number.parseInt(hourRaw, 10);
  if (
    !Number.isFinite(minute) ||
    minute < 0 ||
    minute > 59 ||
    !Number.isFinite(hour) ||
    hour < 0 ||
    hour > 23 ||
    monthRaw !== "*"
  ) {
    return null;
  }
  const timeLocal = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (domRaw === "*" && dowRaw === "*") {
    return {
      frequency: "daily",
      dayOfWeek: null,
      dayOfMonth: null,
      timeLocal,
    };
  }
  if (domRaw === "*") {
    const dayOfWeek = Number.parseInt(dowRaw, 10);
    if (dayOfWeek < 0 || dayOfWeek > 6) return null;
    return { frequency: "weekly", dayOfWeek, dayOfMonth: null, timeLocal };
  }
  if (dowRaw === "*") {
    const dayOfMonth = Number.parseInt(domRaw, 10);
    if (dayOfMonth < 1 || dayOfMonth > 31) return null;
    return { frequency: "monthly", dayOfWeek: null, dayOfMonth, timeLocal };
  }
  return null;
}

function toResponse(
  stored: Awaited<ReturnType<typeof getReportDeliveryConfig>>,
): DunnDailyReportSettings {
  const fallback = defaults();
  if (!stored) return fallback;
  const parsedCron = parseCron(stored.config.schedule_cron);
  return {
    brandKey: DUNN_BRAND_KEY,
    reportKey: DUNN_DAILY_REPORT_KEY,
    storeMode: "include",
    selectedStoreIds: stored.selectedStoreIds,
    recipients: stored.recipients,
    schedule: {
      enabled: stored.config.schedule_enabled,
      frequency: parsedCron?.frequency ?? "daily",
      dayOfWeek: parsedCron?.dayOfWeek ?? null,
      dayOfMonth: parsedCron?.dayOfMonth ?? null,
      timeLocal: parsedCron?.timeLocal ?? fallback.schedule.timeLocal,
      timezone: stored.config.schedule_timezone || fallback.schedule.timezone,
      manualSendEnabled: stored.config.manual_send_enabled,
    },
    emailTemplate: {
      subject:
        stored.config.email_subject_template?.trim() ||
        fallback.emailTemplate.subject,
      body:
        resolveDunnReportEmailBodyTemplate(stored.config.email_body_template) ||
        fallback.emailTemplate.body,
    },
    updatedAt: stored.config.updated_at?.toISOString?.() ?? null,
  };
}

export async function getDunnDailyReportSettings(): Promise<DunnDailyReportSettings> {
  return toResponse(
    await getReportDeliveryConfig(DUNN_BRAND_KEY, DUNN_DAILY_REPORT_KEY),
  );
}

export async function saveDunnDailyReportSettings(
  raw: unknown,
): Promise<DunnDailyReportSettings> {
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const schedule = normalizeSchedule(body.schedule);
  const email =
    body.emailTemplate &&
    typeof body.emailTemplate === "object" &&
    !Array.isArray(body.emailTemplate)
      ? (body.emailTemplate as Record<string, unknown>)
      : {};
  const selectedStoreIds = positiveInts(body.selectedStoreIds);
  if (selectedStoreIds.length === 0) {
    throw new DunnDailyReportSettingsValidationError(
      "select at least one Dunn store",
    );
  }

  const input: UpsertReportDeliveryConfigInput = {
    brandKey: DUNN_BRAND_KEY,
    reportKey: DUNN_DAILY_REPORT_KEY,
    storeMode: "include",
    selectedStoreIds,
    recipients: recipients(body.recipients),
    scheduleEnabled: schedule.enabled,
    scheduleFrequency: schedule.frequency,
    scheduleDayOfWeek: schedule.dayOfWeek,
    scheduleDayOfMonth: schedule.dayOfMonth,
    scheduleTimeLocal: schedule.timeLocal,
    scheduleCron: buildCron(schedule),
    scheduleTimezone: schedule.timezone,
    manualSendEnabled: schedule.manualSendEnabled,
    emailSubjectTemplate: normalizedText(
      email.subject,
      DEFAULT_DUNN_REPORT_EMAIL_SUBJECT,
      200,
      "email subject",
    ),
    emailBodyTemplate: normalizedText(
      email.body,
      DEFAULT_DUNN_REPORT_EMAIL_BODY,
      4000,
      "email body",
    ),
  };
  return toResponse(await upsertReportDeliveryConfig(input));
}

export async function getActiveDunnDailyReportStoreIds(): Promise<number[]> {
  const [settings, stores] = await Promise.all([
    getDunnDailyReportSettings(),
    getBrandStoreMetadata(DUNN_BRAND_KEY),
  ]);
  const available = new Set(
    stores
      .map((store) => Number.parseInt(store.store_key, 10))
      .filter((storeId) => Number.isFinite(storeId) && storeId > 0),
  );
  return settings.selectedStoreIds.filter((storeId) => available.has(storeId));
}
