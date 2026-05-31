const DEFAULT_ALERT_TO = "aaltaraif@galacapitalpartners.com";
const DEFAULT_BASE_URL = "https://api.mailgun.net";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_DEDUPE_WINDOW_MS = 30 * 60 * 1000;

const lastSentByKey = new Map<string, number>();

type RustyFailureAlertInput = {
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

function configuredAlertRecipients(): string[] {
  const raw = getEnvTrimmed("RUSTY_OPS_ALERT_TO");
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

function normalizeRecipients(raw: string[] | undefined): string[] {
  if (!raw || raw.length === 0) return configuredAlertRecipients();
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
  return out.length > 0 ? out : configuredAlertRecipients();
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

function buildBody(input: RustyFailureAlertInput): string {
  const lines = [
    "Rusty Ops Alert",
    "",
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

export async function sendRustyFailureAlert(
  input: RustyFailureAlertInput,
): Promise<void> {
  const apiKey = getEnvTrimmed("MAILGUN_API_KEY");
  const domain = getEnvTrimmed("MAILGUN_DOMAIN");
  const from = getEnvTrimmed("MAILGUN_FROM");

  if (!apiKey || !domain || !from) {
    console.warn(
      "[rusty/ops-alert] skipped; missing MAILGUN_API_KEY / MAILGUN_DOMAIN / MAILGUN_FROM",
    );
    return;
  }

  const dedupeKey = (
    input.dedupeKey || `${input.source}|${input.summary}`
  ).slice(0, 300);
  if (shouldSuppressByDedupe(dedupeKey)) {
    return;
  }

  const baseUrl = getEnvTrimmed("MAILGUN_BASE_URL") || DEFAULT_BASE_URL;
  const timeoutMs = toPositiveInt(
    getEnvTrimmed("MAILGUN_TIMEOUT_MS"),
    DEFAULT_TIMEOUT_MS,
  );
  const subject = `[Rusty Ops Alert] ${input.source}: ${input.summary}`.slice(
    0,
    200,
  );
  const body = buildBody(input);
  const recipients = normalizeRecipients(input.recipients);
  const url = `${baseUrl.replace(/\/+$/u, "")}/v3/${encodeURIComponent(domain)}/messages`;

  const form = new FormData();
  form.append("from", from);
  form.append("to", recipients.join(","));
  form.append("subject", subject);
  form.append("text", body);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`,
      },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const responseBody = await response.text().catch(() => "");
      console.error(
        `[rusty/ops-alert] send failed status=${response.status} body=${responseBody || response.statusText}`,
      );
    }
  } catch (error) {
    console.error("[rusty/ops-alert] send error:", error);
  }
}
