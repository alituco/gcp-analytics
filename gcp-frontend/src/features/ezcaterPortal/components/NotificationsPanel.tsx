import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, inputClass } from "../constants";
import { timestamp } from "../utils/formatters";

type Props = Pick<
  EzcaterDashboardState,
  | "accountLabel"
  | "dashboard"
  | "busy"
  | "request"
  | "emailEnabled"
  | "setEmailEnabled"
  | "emailRecipients"
  | "setEmailRecipients"
  | "emailDirty"
>;

export function NotificationsPanel({
  accountLabel,
  dashboard,
  busy,
  request,
  emailEnabled,
  setEmailEnabled,
  emailRecipients,
  setEmailRecipients,
  emailDirty,
}: Props) {
  return (
    <section
      className="mt-6 rounded-xl border border-gray-700 p-6"
      aria-labelledby="email-settings-heading"
    >
      <h2 id="email-settings-heading" className="text-lg font-semibold">
        {accountLabel} email notifications
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Notify these recipients when {accountLabel} sign-in fails, an email code
        is required, a scrape fails, or a dry run finishes. Add one email per
        line, or separate with commas.
      </p>
      {dashboard?.notifications?.issue && (
        <p role="alert" className="mt-3 text-sm text-amber-300">
          Email is not ready: {dashboard.notifications.issue}
        </p>
      )}
      <form
        className="mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          void request("notifications", {
            enabled: emailEnabled,
            recipients: emailRecipients.split(/[\s,;]+/).filter(Boolean),
          });
        }}
      >
        <label className="block text-sm">
          <input
            type="checkbox"
            checked={emailEnabled}
            disabled={!!busy || !dashboard}
            onChange={(e) => {
              emailDirty.current = true;
              setEmailEnabled(e.target.checked);
            }}
          />{" "}
          Enable email notifications
        </label>
        <label className="mt-3 block text-sm">
          Recipients
          <textarea
            rows={3}
            className={inputClass}
            value={emailRecipients}
            disabled={!!busy || !dashboard}
            placeholder="name@example.com"
            onChange={(e) => {
              emailDirty.current = true;
              setEmailRecipients(e.target.value);
            }}
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-4">
          <button className={buttonClass} disabled={!!busy || !dashboard}>
            {busy === "notifications" ? "Saving…" : "Save email settings"}
          </button>
          {emailDirty.current && (
            <span className="text-xs text-amber-300">Unsaved changes</span>
          )}
          <button
            type="button"
            className={buttonClass}
            disabled={
              !!busy ||
              !dashboard?.notifications?.enabled ||
              !dashboard?.notifications?.transportReady ||
              emailDirty.current
            }
            onClick={() => void request("test-email")}
          >
            {busy === "test-email" ? "Queuing…" : "Send test email"}
          </button>
        </div>
      </form>
      <details className="mt-4">
        <summary>Email history</summary>
        <p className="mt-2 text-xs text-gray-400">
          Sent means accepted by the mail server, not confirmed in the
          recipient’s inbox. The local worker must be running.
        </p>
        {!dashboard?.emailHistory?.length ? (
          <p className="mt-3 text-sm text-gray-400">No notifications yet.</p>
        ) : (
          <ul className="mt-3 space-y-4">
            {dashboard.emailHistory.map((e) => (
              <li key={e.id} className="text-sm">
                <strong>
                  {e.kind.replaceAll("_", " ")} ·{" "}
                  {e.status === "pending" && e.error ? "blocked" : e.status}
                </strong>{" "}
                · {timestamp(e.createdAt)}
                {e.recipients.length > 0 && (
                  <div>{e.recipients.join(", ")}</div>
                )}
                {e.error && <p className="text-amber-300">{e.error}</p>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
