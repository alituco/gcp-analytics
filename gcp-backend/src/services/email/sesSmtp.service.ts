import nodemailer from "nodemailer";

const DEFAULT_HOST = "email-smtp.us-west-2.amazonaws.com";
const DEFAULT_PORT = 587;
const DEFAULT_FROM = "Dashboard360 <noreply@dashboard360.cloud>";
const DEFAULT_TIMEOUT_MS = 60_000;

export type SesSmtpAttachment = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

export type SesSmtpEmailInput = {
  from?: string;
  replyTo?: string;
  recipients: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: SesSmtpAttachment[];
};

function envTrimmed(name: string): string {
  return String(process.env[name] ?? "").trim();
}

function positiveInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizedRecipient(value: string): string {
  const bracketed = value.match(/<([^>]+)>/);
  return String(bracketed?.[1] ?? value)
    .trim()
    .toLowerCase();
}

export function assertEmailDeliveryAllowed(recipients: string[]): void {
  const mode = (
    envTrimmed("EMAIL_DELIVERY_MODE") || "production"
  ).toLowerCase();
  if (["blocked", "disabled", "off"].includes(mode)) {
    throw new Error(`email delivery is disabled (mode=${mode})`);
  }
  if (!["production", "live", "allowlist"].includes(mode)) {
    throw new Error(`unsupported EMAIL_DELIVERY_MODE: ${mode}`);
  }
  if (recipients.length === 0) {
    throw new Error("email delivery requires at least one recipient");
  }
  if (mode !== "allowlist") return;

  const allowlist = new Set(
    envTrimmed("EMAIL_DELIVERY_ALLOWLIST")
      .split(",")
      .map(normalizedRecipient)
      .filter(Boolean),
  );
  if (allowlist.size === 0) {
    throw new Error(
      "EMAIL_DELIVERY_ALLOWLIST is required when EMAIL_DELIVERY_MODE=allowlist",
    );
  }

  const disallowed = recipients
    .map(normalizedRecipient)
    .filter((recipient) => !allowlist.has(recipient));
  if (disallowed.length > 0) {
    throw new Error(
      `email recipient is not permitted by the staging allowlist: ${disallowed.join(", ")}`,
    );
  }
}

export function missingSesSmtpEnvironment(): string[] {
  return ["SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"].filter(
    (name) => !envTrimmed(name),
  );
}

export async function sendSesSmtpEmail(
  input: SesSmtpEmailInput,
): Promise<string | null> {
  assertEmailDeliveryAllowed(input.recipients);

  const missing = missingSesSmtpEnvironment();
  if (missing.length > 0) {
    throw new Error(`missing required environment: ${missing.join(", ")}`);
  }

  const host = envTrimmed("SES_SMTP_HOST") || DEFAULT_HOST;
  const port = positiveInt(envTrimmed("SES_SMTP_PORT"), DEFAULT_PORT);
  if (port > 65_535) {
    throw new Error("SES_SMTP_PORT must be between 1 and 65535");
  }
  const timeoutMs = positiveInt(
    envTrimmed("SES_SMTP_TIMEOUT_MS"),
    DEFAULT_TIMEOUT_MS,
  );
  const from =
    input.from?.trim() || envTrimmed("SES_SMTP_FROM") || DEFAULT_FROM;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: {
      user: envTrimmed("SES_SMTP_USERNAME"),
      pass: envTrimmed("SES_SMTP_PASSWORD"),
    },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });

  const info = await transporter.sendMail({
    from,
    replyTo: input.replyTo?.trim() || undefined,
    to: input.recipients,
    subject: input.subject,
    text: input.text,
    html: input.html,
    attachments: input.attachments,
  });
  return String(info.messageId ?? "").trim() || null;
}
