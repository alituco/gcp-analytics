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

export function missingSesSmtpEnvironment(): string[] {
  return ["SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"].filter(
    (name) => !envTrimmed(name),
  );
}

export async function sendSesSmtpEmail(
  input: SesSmtpEmailInput,
): Promise<string | null> {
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
  const from = envTrimmed("SES_SMTP_FROM") || DEFAULT_FROM;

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
    to: input.recipients,
    subject: input.subject,
    text: input.text,
    html: input.html,
    attachments: input.attachments,
  });
  return String(info.messageId ?? "").trim() || null;
}
