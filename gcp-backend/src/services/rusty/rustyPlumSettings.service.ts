import {
  getReportDeliveryConfig,
  upsertReportDeliveryConfig,
  type UpsertReportDeliveryConfigInput,
} from "../../repositories/reportDelivery.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

const BRAND_KEY = "rusty_taco";
const REPORT_KEY = "plum_daily_sales";
export const DEFAULT_RUSTY_PLUM_EMAIL_SUBJECT =
  "Rusty Taco Daily Reports ({asOf})";
export const DEFAULT_RUSTY_PLUM_EMAIL_BODY =
  "Attached are the Rusty Taco Daily Sales Report and Rusty Taco Daily Traffic Report for {asOf}. Stores included: {storeCount}.";

export type StoreMode = "include" | "exclude";
export type ScheduleFrequency = "daily" | "weekly" | "monthly";

export class RustyPlumSettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RustyPlumSettingsValidationError";
  }
}

export type RustyPlumSettings = {
  brandKey: string;
  reportKey: string;
  storeMode: StoreMode;
  selectedStoreIds: number[];
  recipients: string[];
  schedule: {
    enabled: boolean;
    frequency: ScheduleFrequency;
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

type NormalizedSettingsInput = {
  storeMode: StoreMode;
  selectedStoreIds: number[];
  recipients: string[];
  schedule: RustyPlumSettings["schedule"];
  emailTemplate: RustyPlumSettings["emailTemplate"];
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_LOCAL_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

type ParsedScheduleCron = {
  frequency: ScheduleFrequency;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timeLocal: string;
};

function defaults(): RustyPlumSettings {
  return {
    brandKey: BRAND_KEY,
    reportKey: REPORT_KEY,
    storeMode: "include",
    selectedStoreIds: [],
    recipients: [],
    schedule: {
      enabled: false,
      frequency: "daily",
      dayOfWeek: 1,
      dayOfMonth: 1,
      timeLocal: "04:00",
      timezone: "America/Los_Angeles",
      manualSendEnabled: true,
    },
    emailTemplate: {
      subject: DEFAULT_RUSTY_PLUM_EMAIL_SUBJECT,
      body: DEFAULT_RUSTY_PLUM_EMAIL_BODY,
    },
    updatedAt: null,
  };
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export function resolveEffectiveRustyPlumStoreIds(input: {
  availableStoreIds: number[];
  storeMode: StoreMode;
  selectedStoreIds: number[];
}): number[] {
  const available = [...new Set(input.availableStoreIds)]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
    .sort((a, b) => a - b);
  const availableSet = new Set(available);
  const selected = [...new Set(input.selectedStoreIds)]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
    .filter((n) => availableSet.has(n))
    .sort((a, b) => a - b);

  if (input.storeMode === "exclude") {
    const excluded = new Set(selected);
    return available.filter((id) => !excluded.has(id));
  }

  return selected;
}

export async function getActiveRustyPlumStoreIds(): Promise<number[]> {
  const [settings, brandStores] = await Promise.all([
    getRustyPlumSettings(),
    getBrandStoreMetadata(BRAND_KEY),
  ]);
  const activeStoreIds = brandStores
    .map((store) => normalizeStoreIdNum(store.store_key))
    .filter((storeId): storeId is number => storeId !== null);

  return resolveEffectiveRustyPlumStoreIds({
    availableStoreIds: activeStoreIds,
    storeMode: settings.storeMode,
    selectedStoreIds: settings.selectedStoreIds,
  });
}

function asPositiveInt(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : NaN;
  if (!Number.isFinite(n)) return null;
  const out = Math.trunc(n);
  return out > 0 ? out : null;
}

function asInteger(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
}

function uniqueSortedPositiveInts(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  for (const value of raw) {
    const n = asPositiveInt(value);
    if (n == null) continue;
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

function normalizeRecipients(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const email = String(item ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) {
      throw new RustyPlumSettingsValidationError(
        `invalid recipient email: ${email}`,
      );
    }
    if (seen.has(email)) {
      throw new RustyPlumSettingsValidationError(
        `duplicate recipient email: ${email}`,
      );
    }
    seen.add(email);
    out.push(email);
  }
  return out;
}

function normalizeSchedule(raw: unknown): RustyPlumSettings["schedule"] {
  const fallback = defaults().schedule;
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const enabled =
    typeof input.enabled === "boolean" ? input.enabled : fallback.enabled;

  const frequencyRaw =
    typeof input.frequency === "string"
      ? input.frequency.trim().toLowerCase()
      : fallback.frequency;
  const frequency: ScheduleFrequency =
    frequencyRaw === "daily" ||
    frequencyRaw === "weekly" ||
    frequencyRaw === "monthly"
      ? frequencyRaw
      : fallback.frequency;

  const dayOfWeekRaw = asInteger(input.dayOfWeek);
  const dayOfWeek =
    dayOfWeekRaw != null && dayOfWeekRaw >= 0 && dayOfWeekRaw <= 6
      ? dayOfWeekRaw
      : null;

  const dayOfMonthRaw = asPositiveInt(input.dayOfMonth);
  const dayOfMonth =
    dayOfMonthRaw != null && dayOfMonthRaw >= 1 && dayOfMonthRaw <= 31
      ? dayOfMonthRaw
      : null;

  const timeLocal =
    typeof input.timeLocal === "string" && TIME_LOCAL_RE.test(input.timeLocal)
      ? input.timeLocal
      : fallback.timeLocal;

  const timezoneRaw =
    typeof input.timezone === "string" ? input.timezone.trim() : "";
  const timezone = timezoneRaw || fallback.timezone;

  const manualSendEnabled =
    typeof input.manualSendEnabled === "boolean"
      ? input.manualSendEnabled
      : fallback.manualSendEnabled;

  return {
    enabled,
    frequency,
    dayOfWeek:
      frequency === "weekly" ? (dayOfWeek ?? fallback.dayOfWeek) : dayOfWeek,
    dayOfMonth:
      frequency === "monthly"
        ? (dayOfMonth ?? fallback.dayOfMonth)
        : dayOfMonth,
    timeLocal,
    timezone,
    manualSendEnabled,
  };
}

function normalizeTemplateText(input: {
  raw: unknown;
  fallback: string;
  fieldName: string;
  maxLength: number;
}): string {
  if (input.raw === undefined || input.raw === null) return input.fallback;
  const text = String(input.raw).trim();
  if (!text) return input.fallback;
  if (text.length > input.maxLength) {
    throw new RustyPlumSettingsValidationError(
      `${input.fieldName} must be ${input.maxLength} characters or fewer`,
    );
  }
  return text;
}

function normalizeEmailTemplate(
  raw: unknown,
): RustyPlumSettings["emailTemplate"] {
  const fallback = defaults().emailTemplate;
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  return {
    subject: normalizeTemplateText({
      raw: input.subject,
      fallback: fallback.subject,
      fieldName: "email subject",
      maxLength: 200,
    }),
    body: normalizeTemplateText({
      raw: input.body,
      fallback: fallback.body,
      fieldName: "email body",
      maxLength: 4000,
    }),
  };
}

function normalizeInput(raw: unknown): NormalizedSettingsInput {
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const storeModeRaw =
    typeof body.storeMode === "string"
      ? body.storeMode.trim().toLowerCase()
      : "";
  if (storeModeRaw !== "include" && storeModeRaw !== "exclude") {
    throw new RustyPlumSettingsValidationError(
      "storeMode must be include or exclude",
    );
  }

  return {
    storeMode: storeModeRaw,
    selectedStoreIds: uniqueSortedPositiveInts(body.selectedStoreIds),
    recipients: normalizeRecipients(body.recipients),
    schedule: normalizeSchedule(body.schedule),
    emailTemplate: normalizeEmailTemplate(body.emailTemplate),
  };
}

function parseScheduleCron(
  cron: string | null | undefined,
): ParsedScheduleCron | null {
  const text = String(cron ?? "").trim();
  if (!text) return null;
  const parts = text.split(/\s+/);
  if (parts.length !== 5) return null;

  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts;
  const minute = Number.parseInt(minuteRaw, 10);
  const hour = Number.parseInt(hourRaw, 10);
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) return null;
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  if (monthRaw !== "*") return null;

  const timeLocal = `${String(hour).padStart(2, "0")}:${String(minute).padStart(
    2,
    "0",
  )}`;

  if (domRaw === "*" && dowRaw === "*") {
    return {
      frequency: "daily",
      dayOfWeek: null,
      dayOfMonth: null,
      timeLocal,
    };
  }

  if (domRaw === "*") {
    const dow = Number.parseInt(dowRaw, 10);
    if (!Number.isFinite(dow) || dow < 0 || dow > 6) return null;
    return {
      frequency: "weekly",
      dayOfWeek: dow,
      dayOfMonth: null,
      timeLocal,
    };
  }

  if (dowRaw === "*") {
    const dom = Number.parseInt(domRaw, 10);
    if (!Number.isFinite(dom) || dom < 1 || dom > 31) return null;
    return {
      frequency: "monthly",
      dayOfWeek: null,
      dayOfMonth: dom,
      timeLocal,
    };
  }

  return null;
}

function buildScheduleCron(
  schedule: RustyPlumSettings["schedule"],
): string | null {
  if (!schedule.enabled) return null;

  const [hourStr, minuteStr] = schedule.timeLocal.split(":");
  const hour = Number.parseInt(hourStr, 10);
  const minute = Number.parseInt(minuteStr, 10);
  if (
    !Number.isFinite(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isFinite(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  if (schedule.frequency === "weekly") {
    const dow = schedule.dayOfWeek ?? 1;
    return `${minute} ${hour} * * ${dow}`;
  }

  if (schedule.frequency === "monthly") {
    const dom = schedule.dayOfMonth ?? 1;
    return `${minute} ${hour} ${dom} * *`;
  }

  return `${minute} ${hour} * * *`;
}

function toResponse(
  stored: {
    config: {
      store_mode: string;
      schedule_enabled: boolean;
      schedule_cron: string | null;
      schedule_frequency: string;
      schedule_day_of_week: number | null;
      schedule_day_of_month: number | null;
      schedule_time_local: string;
      schedule_timezone: string;
      manual_send_enabled: boolean;
      email_subject_template: string | null;
      email_body_template: string | null;
      updated_at: Date;
    };
    selectedStoreIds: number[];
    recipients: string[];
  } | null,
): RustyPlumSettings {
  const base = defaults();
  if (!stored) return base;

  const cfg = stored.config;
  const storeMode =
    cfg.store_mode === "include" || cfg.store_mode === "exclude"
      ? cfg.store_mode
      : base.storeMode;
  const frequency =
    cfg.schedule_frequency === "daily" ||
    cfg.schedule_frequency === "weekly" ||
    cfg.schedule_frequency === "monthly"
      ? cfg.schedule_frequency
      : base.schedule.frequency;
  const parsedCron = parseScheduleCron(cfg.schedule_cron);

  return {
    brandKey: BRAND_KEY,
    reportKey: REPORT_KEY,
    storeMode,
    selectedStoreIds: stored.selectedStoreIds,
    recipients: stored.recipients,
    schedule: {
      enabled: cfg.schedule_enabled,
      frequency: parsedCron?.frequency ?? frequency,
      dayOfWeek: parsedCron?.dayOfWeek ?? cfg.schedule_day_of_week,
      dayOfMonth: parsedCron?.dayOfMonth ?? cfg.schedule_day_of_month,
      timeLocal:
        parsedCron?.timeLocal ??
        cfg.schedule_time_local ??
        base.schedule.timeLocal,
      timezone: cfg.schedule_timezone || base.schedule.timezone,
      manualSendEnabled: cfg.manual_send_enabled,
    },
    emailTemplate: {
      subject:
        typeof cfg.email_subject_template === "string" &&
        cfg.email_subject_template.trim()
          ? cfg.email_subject_template
          : base.emailTemplate.subject,
      body:
        typeof cfg.email_body_template === "string" &&
        cfg.email_body_template.trim()
          ? cfg.email_body_template
          : base.emailTemplate.body,
    },
    updatedAt: cfg.updated_at?.toISOString?.() ?? null,
  };
}

export async function getRustyPlumSettings(): Promise<RustyPlumSettings> {
  const stored = await getReportDeliveryConfig(BRAND_KEY, REPORT_KEY);
  return toResponse(stored);
}

export async function saveRustyPlumSettings(
  rawInput: unknown,
): Promise<RustyPlumSettings> {
  const normalized = normalizeInput(rawInput);
  const upsertInput: UpsertReportDeliveryConfigInput = {
    brandKey: BRAND_KEY,
    reportKey: REPORT_KEY,
    storeMode: normalized.storeMode,
    selectedStoreIds: normalized.selectedStoreIds,
    recipients: normalized.recipients,
    scheduleEnabled: normalized.schedule.enabled,
    scheduleFrequency: normalized.schedule.frequency,
    scheduleDayOfWeek: normalized.schedule.dayOfWeek,
    scheduleDayOfMonth: normalized.schedule.dayOfMonth,
    scheduleTimeLocal: normalized.schedule.timeLocal,
    scheduleCron: buildScheduleCron(normalized.schedule),
    scheduleTimezone: normalized.schedule.timezone,
    manualSendEnabled: normalized.schedule.manualSendEnabled,
    emailSubjectTemplate: normalized.emailTemplate.subject,
    emailBodyTemplate: normalized.emailTemplate.body,
  };
  const stored = await upsertReportDeliveryConfig(upsertInput);
  return toResponse(stored);
}
