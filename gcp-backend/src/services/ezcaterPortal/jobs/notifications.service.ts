import { randomUUID } from "node:crypto";
import { pool } from "../../../config/db";
import { enabled, connectionAction } from "../auth/portalConnection.service";
import { getPortalAccount } from "../config/accounts";
import { portalEnvironment, portalPageUrl } from "../config/runtime";
import { diagnostic } from "../diagnostics";
import {
  assertEmailDeliveryAllowed,
  missingSesSmtpEnvironment,
  sendSesSmtpEmail,
} from "../../email/sesSmtp.service";

export function validateRecipients(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20)
    throw new Error("Choose up to 20 valid email recipients.");
  const recipients = [
    ...new Set(
      value.map((v) => {
        if (typeof v !== "string")
          throw new Error("Choose valid email recipients.");
        const s = v.trim().toLowerCase();
        if (
          s.length > 254 ||
          !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(
            s,
          )
        )
          throw new Error("Choose valid email recipients.");
        return s;
      }),
    ),
  ];
  return recipients;
}
function guard() {
  if (!enabled()) throw new Error("Staging ezCater feature is disabled.");
}
export async function ensureAccountSettings(accountKey: string) {
  guard();
  getPortalAccount(accountKey);
  if (process.env.EZCATER_PORTAL_READ_ONLY === "true") return;
  await pool.query(
    "INSERT INTO public.ezcater_portal_settings(account_key) VALUES($1) ON CONFLICT(account_key) DO NOTHING",
    [accountKey],
  );
}
export async function notificationSettings(accountKey: string) {
  guard();
  await ensureAccountSettings(accountKey);
  const row = (
    await pool.query(
      "SELECT email_enabled AS enabled,email_recipients AS recipients FROM public.ezcater_portal_settings WHERE account_key=$1",
      [accountKey],
    )
  ).rows[0];
  let issue: string | null = null;
  const missing = missingSesSmtpEnvironment();
  if (missing.length)
    issue = `Configure ${missing.join(" and ")} for the API and worker.`;
  else if (!row.recipients.length)
    issue = "Add at least one notification recipient.";
  else {
    try {
      assertEmailDeliveryAllowed(row.recipients);
    } catch {
      issue =
        "The email delivery policy blocks one or more recipients. Check EMAIL_DELIVERY_MODE and EMAIL_DELIVERY_ALLOWLIST.";
    }
  }
  return { ...row, transportReady: !issue, issue };
}
export async function saveNotificationSettings(
  accountKey: string,
  actor: number,
  input: unknown,
) {
  guard();
  await ensureAccountSettings(accountKey);
  const v = input as { enabled?: unknown; recipients?: unknown };
  if (!v || typeof v.enabled !== "boolean")
    throw new Error("Choose an email notification setting.");
  const recipients = validateRecipients(v.recipients);
  if (v.enabled && !recipients.length)
    throw new Error(
      "Choose at least one email recipient before enabling notifications.",
    );
  await pool.query(
    "UPDATE public.ezcater_portal_settings SET email_enabled=$1,email_recipients=$2,updated_by=$3,updated_at=now() WHERE account_key=$4",
    [v.enabled, recipients, actor, accountKey],
  );
  if (v.enabled)
    await pool.query(
      `UPDATE public.ezcater_portal_alerts SET notification_status='pending',notification_attempts=0,
    notification_error=NULL,next_attempt_at=now() WHERE account_key=$1 AND resolved_at IS NULL AND acknowledged_at IS NULL AND notification_status IN ('local_only','pending','failed')`,
      [accountKey],
    );
  return notificationSettings(accountKey);
}
export async function createNotification(
  accountKey: string,
  kind: string,
  message: string,
  runId: string | null,
  dedupeKey: string,
) {
  guard();
  await ensureAccountSettings(accountKey);
  // Duplicate polling does not erase acknowledgement, resend a delivered email,
  // or reset retries. A resolved incident can be reopened as a new occurrence.
  await pool.query(
    `INSERT INTO public.ezcater_portal_alerts(id,run_id,kind,message,dedupe_key,notification_status,account_key)
    SELECT $1,$2,$3,$4,$5,CASE WHEN email_enabled THEN 'pending' ELSE 'local_only' END,$6 FROM public.ezcater_portal_settings WHERE account_key=$6
    ON CONFLICT(account_key,dedupe_key) DO UPDATE SET resolved_at=NULL,acknowledged_at=NULL,acknowledged_by=NULL,
      message=EXCLUDED.message,created_at=now(),notification_status=EXCLUDED.notification_status,
      notification_attempts=0,notification_error=NULL,notification_message_id=NULL,next_attempt_at=now()
    WHERE ezcater_portal_alerts.resolved_at IS NOT NULL`,
    [randomUUID(), runId, kind, message, dedupeKey, accountKey],
  );
}
export async function recordConnectionStatus(accountKey: string) {
  guard();
  getPortalAccount(accountKey);
  const state = await connectionAction(accountKey, 1, "status");
  if (state.status === "connected") {
    await pool.query(
      `UPDATE public.ezcater_portal_alerts SET resolved_at=now() WHERE account_key=$1 AND kind IN ('verification_required','connection_failed','reconnect_required','browser_attention_required','needs_verification') AND resolved_at IS NULL`,
      [accountKey],
    );
  } else if (
    state.status === "verification_required" ||
    state.status === "browser_attention_required" ||
    state.status === "reconnect_required"
  ) {
    const kind = state.status;
    const stamp = String(
      state.verificationRequestedAt || state.checkedAt || "current",
    );
    await createNotification(
      accountKey,
      kind,
      kind === "verification_required"
        ? "ezCater requested an email verification code. Open the ezCater operations page to complete sign-in. The code itself is only in the email from ezCater."
        : kind === "browser_attention_required"
          ? "Open the scraper machine's browser to complete the CAPTCHA or login prompt. The same login will continue automatically afterward."
          : "The ezCater connection needs attention. Reconnect on the operations page before the next scrape.",
      null,
      `connection:${kind}:${stamp}`,
    );
  }
}
export async function queueTestEmail(accountKey: string, actor: number) {
  const s = await notificationSettings(accountKey);
  if (!s.enabled)
    throw new Error("Choose to enable email notifications first.");
  if (!s.transportReady) throw new Error(`Email not ready: ${s.issue}`);
  await createNotification(
    accountKey,
    "email_test",
    "This is a test of the ezCater operations notification system. No scrape was run and no financial data was changed.",
    null,
    `email-test:${actor}:${Math.floor(Date.now() / 60000)}`,
  );
  return {
    ok: true,
    message: "Test email queued. Delivery status appears in Email history.",
  };
}
export async function deliverNotifications(
  accountKey: string,
  workerMonitor = false,
) {
  const account = getPortalAccount(accountKey);
  const s = await notificationSettings(accountKey);
  if (!s.enabled) return;
  const records = (
    await pool.query(
      `SELECT * FROM public.ezcater_portal_alerts WHERE account_key=$1 AND notification_status IN ('pending','failed')
    AND notification_attempts<3 AND resolved_at IS NULL AND acknowledged_at IS NULL AND next_attempt_at<=now()
    AND ${workerMonitor ? "kind='worker_offline'" : "kind<>'worker_offline'"} ORDER BY created_at LIMIT 3`,
      [accountKey],
    )
  ).rows;
  for (const r of records) {
    if (!s.transportReady) {
      await pool.query(
        `UPDATE public.ezcater_portal_alerts SET notification_error=$2,next_attempt_at=now()+interval '1 minute' WHERE id=$1 AND account_key=$3`,
        [r.id, s.issue, accountKey],
      );
      continue; // Missing configuration is visible; do not exhaust send attempts.
    }
    try {
      const id = await sendSesSmtpEmail({
        recipients: s.recipients,
        subject:
          `${portalEnvironment() === "production" ? "" : "[Staging] "}${account.label} · ` +
          (r.kind === "email_test"
            ? "ezCater test notification"
            : r.kind === "dry_run_complete"
              ? "ezCater dry run completed"
              : "ezCater needs attention"),
        text: `Account: ${account.label}\n${r.message}\n\n${r.run_id ? `Run: ${r.run_id}\n` : ""}Open ezCater operations: ${portalPageUrl(accountKey)}\nNo verification codes or credentials are included in this notification.`,
      });
      await pool.query(
        `UPDATE public.ezcater_portal_alerts SET notification_status='sent',notification_attempts=notification_attempts+1,
        notification_error=NULL,notification_recipients=$2,notification_message_id=$3 WHERE id=$1 AND account_key=$4`,
        [r.id, s.recipients, id, accountKey],
      );
    } catch {
      diagnostic(
        { accountKey, runId: r.run_id || undefined, stage: "notification" },
        "INTERNAL",
      );
      await pool.query(
        `UPDATE public.ezcater_portal_alerts SET notification_status='failed',notification_attempts=notification_attempts+1,
        notification_error='Email delivery failed. Check SMTP credentials, verified sender and recipient restrictions.',notification_recipients=$2,
        next_attempt_at=now()+interval '5 minutes' WHERE id=$1 AND account_key=$3`,
        [r.id, s.recipients, accountKey],
      );
    }
  }
}
