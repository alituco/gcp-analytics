import {
  missingSesSmtpEnvironment,
  sendSesSmtpEmail,
} from "../email/sesSmtp.service";

const DEFAULT_ALERT_TO = "aaltaraif@galacapitalpartners.com";
const DEFAULT_DEDUPE_WINDOW_MS = 30 * 60 * 1000;

const lastSentByKey = new Map<string, number>();

type PlumFailureAlertInput = {
  brandKey: "rusty_taco" | "dunn_brothers" | "mooyah";
  source: string;
  summary: string;
  detail?: string;
  metadata?: Record<string, unknown>;
  dedupeKey?: string;
  recipients?: string[];
};

function getEnvTrimmed(name: string): string {
  return String(process.env[name] ?? "").trim();
}

function toPositiveInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function configuredAlertRecipients(
  brandKey: PlumFailureAlertInput["brandKey"],
): string[] {
  const raw =
    brandKey === "mooyah"
      ? getEnvTrimmed("MOOYAH_OPS_ALERT_TO")
      : (brandKey === "dunn_brothers"
          ? getEnvTrimmed("DUNN_OPS_ALERT_TO")
          : "") || getEnvTrimmed("RUSTY_OPS_ALERT_TO");
  const values = raw ? raw.split(",") : [DEFAULT_ALERT_TO];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const email = value.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out.length > 0 ? out : [DEFAULT_ALERT_TO];
}

function normalizeRecipients(
  raw: string[] | undefined,
  brandKey: PlumFailureAlertInput["brandKey"],
): string[] {
  if (!raw || raw.length === 0) return configuredAlertRecipients(brandKey);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    const email = String(value ?? "")
      .trim()
      .toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out.length > 0 ? out : configuredAlertRecipients(brandKey);
}

function shouldSuppressByDedupe(key: string): boolean {
  const dedupeWindowMs = toPositiveInt(
    getEnvTrimmed("RUSTY_OPS_ALERT_DEDUPE_WINDOW_MS"),
    DEFAULT_DEDUPE_WINDOW_MS,
  );
  const now = Date.now();
  const previous = lastSentByKey.get(key);
  if (previous && now - previous < dedupeWindowMs) return true;
  lastSentByKey.set(key, now);
  return false;
}

function brandLabel(brandKey: PlumFailureAlertInput["brandKey"]): string {
  const labels = {
    rusty_taco: "Rusty Taco",
    dunn_brothers: "Dunn Brothers",
    mooyah: "MOOYAH",
  };
  return labels[brandKey];
}

function buildBody(input: PlumFailureAlertInput): string {
  const label = brandLabel(input.brandKey);
  const lines = [
    `${label} Ops Alert`,
    "",
    `Brand: ${label} (${input.brandKey})`,
    `Source: ${input.source}`,
    `Summary: ${input.summary}`,
    `Time (UTC): ${new Date().toISOString()}`,
  ];

  if (input.detail) {
    lines.push("", "Detail:", input.detail);
  }

  if (input.metadata && Object.keys(input.metadata).length > 0) {
    lines.push("", "Metadata:", JSON.stringify(input.metadata, null, 2));
  }

  return lines.join("\n");
}

export async function sendPlumFailureAlert(
  input: PlumFailureAlertInput,
): Promise<void> {
  const missing = missingSesSmtpEnvironment();
  if (missing.length > 0) {
    console.warn(`[rusty/ops-alert] skipped; missing ${missing.join(" / ")}`);
    return;
  }

  const dedupeKey = (
    input.dedupeKey || `${input.source}|${input.summary}`
  ).slice(0, 300);
  if (shouldSuppressByDedupe(dedupeKey)) {
    return;
  }

  const subject =
    `[${brandLabel(input.brandKey)} Ops Alert] ${input.source}: ${input.summary}`.slice(
      0,
      200,
    );
  const body = buildBody(input);
  const recipients = normalizeRecipients(input.recipients, input.brandKey);

  try {
    await sendSesSmtpEmail({ recipients, subject, text: body });
  } catch (error) {
    console.error("[rusty/ops-alert] send error:", error);
  }
}

export async function sendRustyFailureAlert(
  input: Omit<PlumFailureAlertInput, "brandKey">,
): Promise<void> {
  return sendPlumFailureAlert({ ...input, brandKey: "rusty_taco" });
}
