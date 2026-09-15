import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

type Settings = {
  enabled: boolean;
  weekday: number;
  timeLocal: string;
  timezone: string;
};
type Run = {
  id: string;
  status:
    | "queued"
    | "running"
    | "needs_verification"
    | "needs_review"
    | "failed"
    | "succeeded"
    | "cancelled";
  startDate: string;
  endDate: string;
  trigger: string;
  paymentCount: number | null;
  completedPayments: number;
  orderCount: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  dryRun: boolean;
  notBefore: string | null;
  scheduleTimezone: string | null;
  result: {
    paymentsValidated: number;
    ordersValidated: number;
    totalPayments: string;
    imported: boolean;
  } | null;
};
type Dashboard = {
  connection: { status: string; checkedAt: string | null };
  settings: Settings;
  notifications: {
    enabled: boolean;
    recipients: string[];
    transportReady: boolean;
    issue: string | null;
  };
  emailHistory: {
    id: string;
    kind: string;
    status: string;
    error: string | null;
    attempts: number;
    recipients: string[];
    createdAt: string;
  }[];
  worker: { online: boolean; heartbeatAt: string | null };
  sourceSnapshots: {
    enabled: boolean;
    uploaded: number;
    pending: number;
    uploading: number;
    failed: number;
    lastUploadedAt: string | null;
  };
  runs: Run[];
  alerts: {
    id: string;
    kind: string;
    message: string;
    runId: string | null;
    createdAt: string;
    resolvedAt: string | null;
  }[];
  payments: {
    paymentId: string;
    sentOn: string;
    name: string;
    amount: string;
    orderCount: number;
    updatedAt: string;
  }[];
};
type ActionResult = {
  status?: string;
  error?: string;
  message?: string;
  runId?: string;
};

const timezone = "America/Phoenix";
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const initialSettings: Settings = {
  enabled: false,
  weekday: 1,
  timeLocal: "10:00",
  timezone,
};
const buttonClass =
  "rounded-lg bg-white px-4 py-2 text-sm text-black disabled:opacity-50";
const inputClass =
  "mt-2 block w-full rounded-lg border border-gray-600 bg-transparent p-3 text-inherit";

function previousWeek() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) =>
    parts.find((item) => item.type === type)!.value;
  const today = new Date(
    `${part("year")}-${part("month")}-${part("day")}T00:00:00Z`,
  );
  const end = new Date(today);
  end.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 1);
  const start = new Date(end);
  start.setUTCDate(end.getUTCDate() - 6);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

function timestamp(value: string | null) {
  if (!value) return "Not yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unavailable";
  return date.toLocaleString("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function amount(value: string) {
  const parsed = Number(value);
  return value.trim() && Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : value;
}

function EzcaterConnection() {
  const { checking, user } = useRequireAuth();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const settingsDirtyRef = useRef(false);
  const [dates, setDates] = useState(previousWeek);
  const [busy, setBusy] = useState("");
  const mutationBusy = useRef(false);
  const mutationVersion = useRef(0);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailRecipients, setEmailRecipients] = useState("");
  const emailDirty = useRef(false);
  const [dryRun, setDryRun] = useState(false);
  const [runLater, setRunLater] = useState(false);
  const [runDate, setRunDate] = useState("");
  const [runTime, setRunTime] = useState("10:00");
  const [runTimezone, setRunTimezone] = useState(timezone);

  useEffect(() => {
    if (checking || user?.role !== "admin") return;
    const controller = new AbortController();
    let pending = false;
    async function poll() {
      if (pending || mutationBusy.current) return;
      pending = true;
      const version = mutationVersion.current;
      try {
        const response = await fetch("/api/admin/ezcater-portal/dashboard", {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        });
        const next: Dashboard & { error?: string } = await response.json();
        if (!response.ok || next.error)
          throw new Error(
            next.error || "Unable to refresh the staging dashboard.",
          );
        if (controller.signal.aborted || version !== mutationVersion.current)
          return;
        setDashboard(next);
        setPollError("");
        if (!settingsDirtyRef.current) setSettings(next.settings);
        if (!emailDirty.current && next.notifications) {
          setEmailEnabled(next.notifications.enabled);
          setEmailRecipients(next.notifications.recipients.join("\n"));
        }
      } catch (e) {
        if (!controller.signal.aborted && version === mutationVersion.current)
          setPollError(
            e instanceof Error
              ? e.message
              : "Unable to refresh the staging dashboard.",
          );
      } finally {
        pending = false;
      }
    }
    void poll();
    const interval = window.setInterval(() => void poll(), 5000);
    return () => {
      window.clearInterval(interval);
      controller.abort();
    };
  }, [checking, user?.role]);

  useEffect(() => {
    if (dashboard?.connection.status !== "verification_required") setCode("");
  }, [dashboard?.connection.status]);

  function updateSettings(patch: Partial<Settings>) {
    settingsDirtyRef.current = true;
    setSettingsDirty(true);
    setSettings((old) => ({ ...old, ...patch }));
  }

  async function request(action: string, input: object = {}, key = action) {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    mutationVersion.current++;
    setBusy(key);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/admin/ezcater-portal/${action}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Ezcater-Connection": "1",
        },
        body: JSON.stringify(input),
      });
      const next: ActionResult = await response.json();
      if (next.status && ["start", "verify", "disconnect"].includes(action))
        setDashboard((old) =>
          old
            ? {
                ...old,
                connection: {
                  status: next.status!,
                  checkedAt: new Date().toISOString(),
                },
              }
            : old,
        );
      if (!response.ok || next.error)
        throw new Error(next.error || "The request could not be completed.");
      if (action === "settings") {
        settingsDirtyRef.current = false;
        setSettingsDirty(false);
        setDashboard((old) =>
          old ? { ...old, settings: input as Settings } : old,
        );
        setNotice("Staging schedule saved.");
      } else if (action === "notifications") {
        emailDirty.current = false;
        setNotice(
          "Notification recipients saved. Check the email readiness status below.",
        );
      } else if (action === "test-email") {
        setNotice(
          next.message ||
            "Test email queued. Check Email history for delivery status.",
        );
      } else if (action === "cancel-dry-run") {
        setNotice("Dry run cancelled before starting.");
      } else if (action === "runs") {
        setNotice(
          `Extraction queued${next.runId ? ` · Run ${next.runId}` : ""}. You can close this page; the staging worker will continue the job.`,
        );
      } else if (action === "resume") {
        setNotice("Run queued to resume. Progress will update automatically.");
      } else if (action === "acknowledge") {
        const { alertId } = input as { alertId: string };
        setDashboard((old) =>
          old
            ? {
                ...old,
                alerts: old.alerts.map((alert) =>
                  alert.id === alertId
                    ? { ...alert, resolvedAt: new Date().toISOString() }
                    : alert,
                ),
              }
            : old,
        );
        setNotice("Alert acknowledged. Any paused run still needs attention.");
      } else {
        setNotice(
          next.message ||
            (action === "disconnect"
              ? "Shared staging connection cleared."
              : "Connection updated."),
        );
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Unable to reach the backend. Please try again.",
      );
    } finally {
      if (action === "verify" || action === "start" || action === "disconnect")
        setCode("");
      mutationVersion.current++;
      mutationBusy.current = false;
      setBusy("");
    }
  }

  if (checking)
    return <div className="p-6 animate-pulse">Loading connection…</div>;
  if (user?.role !== "admin")
    return <div className="p-6">Administrators only.</div>;
  const status = dashboard?.connection.status || "unknown";
  const activeAlerts =
    dashboard?.alerts.filter((alert) => !alert.resolvedAt) || [];
  const rangeDays =
    (Date.parse(dates.endDate) - Date.parse(dates.startDate)) / 86400000 + 1;
  const invalidDates =
    !Number.isFinite(rangeDays) || rangeDays < 1 || rangeDays > 31;

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <Link href="/app/analytics" className="text-sm text-gray-400">
        ← Analytics
      </Link>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">ezCater operations</h1>
        <span className="rounded-full border border-amber-500 px-3 py-1 text-xs text-amber-300">
          Staging only
        </span>
      </div>
      <p className="mt-2 text-sm text-gray-400">
        Import payment reports, orders, fees, and reconciliation into staging
        PostgreSQL and preserve source files in S3 when uploads are enabled. The
        connection and schedules are shared by administrators.
      </p>
      <p className="mt-2 text-xs text-gray-400">
        Updates every 5 seconds · Times shown in {timezone}
      </p>
      {pollError && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-amber-600 p-4 text-sm text-amber-300"
        >
          {pollError} Displayed data may be out of date. Retrying automatically.
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-red-700 p-4 text-sm text-red-300"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mt-4 rounded-lg border border-gray-600 p-4 text-sm"
        >
          {notice}
        </p>
      )}
      {!dashboard && !pollError && (
        <p role="status" className="mt-6 animate-pulse text-sm">
          Loading staging operations…
        </p>
      )}

      <div className="operations-grid mt-8 grid gap-6 lg:grid-cols-2">
        <section
          className="rounded-xl border border-gray-700 p-6"
          aria-labelledby="connection-heading"
          aria-busy={
            busy === "start" || busy === "verify" || busy === "disconnect"
          }
        >
          <h2 id="connection-heading" className="text-lg font-semibold">
            Shared connection
          </h2>
          <p className="mt-3 text-sm">
            Status: <strong>{status.replaceAll("_", " ")}</strong>
          </p>
          <p className="mt-2 text-xs text-gray-400">
            Last checked: {timestamp(dashboard?.connection.checkedAt || null)}
          </p>
          <p className="mt-3 text-sm">
            Worker:{" "}
            <strong>
              {!dashboard
                ? "Checking…"
                : dashboard.worker.online
                  ? "Online"
                  : "Offline"}
            </strong>
          </p>
          <p className="mt-2 text-xs text-gray-400">
            Last heartbeat: {timestamp(dashboard?.worker.heartbeatAt || null)}
          </p>
          {dashboard && !dashboard.worker.online && (
            <p className="mt-3 text-sm text-amber-300">
              Queued jobs will wait until the staging worker is running.
            </p>
          )}
          {status === "reconnect_required" && (
            <p className="mt-4 text-sm text-amber-300">
              Reconnect to continue paused runs. If ezCater requires a browser
              challenge, complete sign-in with the existing secure browser
              helper on the staging worker machine, then return here. Never
              paste cookies, passwords, or browser session data into this page.
            </p>
          )}
          {dashboard &&
            status !== "connected" &&
            status !== "verification_required" && (
              <button
                disabled={!!busy}
                onClick={() => void request("start")}
                className={`mt-5 ${buttonClass}`}
              >
                {busy === "start"
                  ? "Connecting…"
                  : status === "reconnect_required"
                    ? "Reconnect ezCater"
                    : "Connect ezCater"}
              </button>
            )}
          {status === "verification_required" && (
            <form
              className="mt-5 space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void request("verify", { code, remember });
              }}
            >
              <label className="block text-sm">
                Email verification code
                <input
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={10}
                  value={code}
                  disabled={!!busy}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/\D/g, ""))
                  }
                  className={inputClass}
                />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={!!busy}
                  onChange={(event) => setRemember(event.target.checked)}
                />
                Remember this connection when ezCater allows it
              </label>
              <p className="text-xs text-gray-400">
                Verification may be needed again before 30 days. Codes are
                cleared after submission; connection credentials and session
                cookies stay on the backend.
              </p>
              <button
                disabled={!!busy || code.length < 4}
                className={buttonClass}
              >
                {busy === "verify" ? "Verifying…" : "Verify connection"}
              </button>
            </form>
          )}
          {dashboard && status !== "disconnected" && (
            <button
              disabled={!!busy}
              onClick={() => void request("disconnect")}
              className="mt-5 block text-sm text-gray-400 underline disabled:opacity-50"
            >
              {busy === "disconnect"
                ? "Clearing…"
                : "Clear shared staging connection"}
            </button>
          )}
        </section>

        <section
          className="rounded-xl border border-gray-700 p-6"
          aria-labelledby="schedule-heading"
        >
          <h2 id="schedule-heading" className="text-lg font-semibold">
            Weekly staging schedule
          </h2>
          <p className="mt-2 text-sm text-gray-400">
            Each scheduled run extracts payments SENT in the previous calendar
            week, Monday through Sunday. Order event dates do not determine this
            range.
          </p>
          <form
            className="mt-5 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void request("settings", settings);
            }}
          >
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={settings.enabled}
                disabled={!!busy || !dashboard}
                onChange={(event) =>
                  updateSettings({ enabled: event.target.checked })
                }
              />
              Enable weekly staging extraction
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                Run on
                <select
                  value={settings.weekday}
                  disabled={!!busy || !dashboard}
                  onChange={(event) =>
                    updateSettings({ weekday: Number(event.target.value) })
                  }
                  className={inputClass}
                >
                  {weekdays.map((day, index) => (
                    <option key={day} value={index} className="bg-gray-900">
                      {day}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Local time
                <input
                  type="time"
                  required
                  value={settings.timeLocal}
                  disabled={!!busy || !dashboard}
                  onChange={(event) =>
                    updateSettings({ timeLocal: event.target.value })
                  }
                  className={inputClass}
                />
              </label>
            </div>
            <label className="block text-sm">
              Schedule timezone
              <input
                required
                list="ezcater-timezones"
                value={settings.timezone}
                disabled={!!busy || !dashboard}
                onChange={(event) =>
                  updateSettings({ timezone: event.target.value })
                }
                className={inputClass}
              />
              <datalist id="ezcater-timezones">
                {[
                  timezone,
                  "America/Los_Angeles",
                  "America/Denver",
                  "America/Chicago",
                  "America/New_York",
                  "UTC",
                ].map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </label>
            <p className="text-xs text-gray-400">
              Scheduling is disabled until an administrator enables it.
            </p>
            <button
              disabled={
                !!busy ||
                !dashboard ||
                !settingsDirty ||
                !settings.timeLocal ||
                !settings.timezone
              }
              className={buttonClass}
            >
              {busy === "settings" ? "Saving…" : "Save schedule"}
            </button>
            {settingsDirty && (
              <span className="ml-3 text-xs text-amber-300">
                Unsaved changes
              </span>
            )}
          </form>
        </section>
      </div>

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="source-storage-heading"
      >
        <h2 id="source-storage-heading" className="text-lg font-semibold">
          Source files in S3
        </h2>
        <p className="mt-2 text-sm text-gray-400">
          Preserve the original workbook, payment, workbook data, order details,
          reconciliation, and manifest for each snapshot. Uploads also retain
          incomplete evidence; only verified financial records are imported.
        </p>
        {!dashboard?.sourceSnapshots ? (
          <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
        ) : (
          <>
            <p className="mt-3 text-sm">
              Uploads{" "}
              {dashboard.sourceSnapshots.enabled ? "enabled" : "disabled"}
              {" · "}Last upload{" "}
              {timestamp(dashboard.sourceSnapshots.lastUploadedAt)}
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              {(
                [
                  ["Uploaded", dashboard.sourceSnapshots.uploaded],
                  ["Pending", dashboard.sourceSnapshots.pending],
                  ["Uploading", dashboard.sourceSnapshots.uploading],
                  ["Failed", dashboard.sourceSnapshots.failed],
                ] as const
              ).map(([label, count]) => (
                <div key={label}>
                  <dt className="text-xs text-gray-400">{label}</dt>
                  <dd className="mt-1 text-lg font-semibold">{count}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-gray-400">
              Counts include historical snapshots. A successful upload confirms
              file storage; reconciliation is checked separately before import.
              Dry runs keep their evidence locally and do not upload to S3.
            </p>
            {dashboard.sourceSnapshots.failed > 0 && (
              <p className="mt-3 text-sm text-amber-300">
                Some source files could not be uploaded. Check the affected run
                and resolve its reported issue before resuming.
              </p>
            )}
          </>
        )}
      </section>

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="email-settings-heading"
      >
        <h2 id="email-settings-heading" className="text-lg font-semibold">
          Email notifications
        </h2>
        <p className="mt-2 text-sm text-gray-400">
          Notify these recipients when sign-in fails, an email code is required,
          a scrape fails, or a dry run finishes. Add one email per line, or
          separate with commas.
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

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="manual-heading"
      >
        <h2 id="manual-heading" className="text-lg font-semibold">
          Run an import or dry run
        </h2>
        <p className="mt-2 text-sm text-gray-400">
          Choose PAYMENT SENT dates, inclusive, up to 31 days per run. Jobs run
          on the staging worker and continue after this page closes.
        </p>
        <form
          className="mt-5 flex flex-wrap items-end gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalidDates)
              void request("runs", {
                ...dates,
                dryRun,
                ...(dryRun && runLater
                  ? { runDate, runTime, timezone: runTimezone }
                  : {}),
              });
          }}
        >
          <label className="block text-sm">
            Payment sent from
            <input
              type="date"
              required
              value={dates.startDate}
              max={dates.endDate || undefined}
              disabled={!!busy}
              onChange={(event) =>
                setDates((old) => ({ ...old, startDate: event.target.value }))
              }
              className={inputClass}
            />
          </label>
          <label className="block text-sm">
            Payment sent through
            <input
              type="date"
              required
              value={dates.endDate}
              min={dates.startDate || undefined}
              disabled={!!busy}
              onChange={(event) =>
                setDates((old) => ({ ...old, endDate: event.target.value }))
              }
              className={inputClass}
            />
          </label>
          <label className="block text-sm">
            <input
              type="checkbox"
              checked={dryRun}
              disabled={!!busy}
              onChange={(e) => {
                setDryRun(e.target.checked);
                if (!e.target.checked) setRunLater(false);
              }}
            />{" "}
            Dry run — validate only, do not import financial records
          </label>
          {dryRun && (
            <label className="block text-sm">
              <input
                type="checkbox"
                checked={runLater}
                disabled={!!busy}
                onChange={(e) => setRunLater(e.target.checked)}
              />{" "}
              Schedule this dry run for a specific date and time
            </label>
          )}
          {dryRun && runLater && (
            <>
              <label className="block text-sm">
                Run date
                <input
                  required
                  type="date"
                  className={inputClass}
                  value={runDate}
                  disabled={!!busy}
                  onChange={(e) => setRunDate(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                Run time
                <input
                  required
                  type="time"
                  className={inputClass}
                  value={runTime}
                  disabled={!!busy}
                  onChange={(e) => setRunTime(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                Run timezone
                <input
                  required
                  className={inputClass}
                  value={runTimezone}
                  list="ezcater-timezones"
                  disabled={!!busy}
                  onChange={(e) => setRunTimezone(e.target.value)}
                />
              </label>
            </>
          )}
          <button
            disabled={!!busy || !dashboard || invalidDates}
            className={buttonClass}
          >
            {busy === "runs"
              ? "Queuing…"
              : dryRun
                ? runLater
                  ? "Schedule dry run"
                  : "Run dry run now"
                : "Queue extraction"}
          </button>
        </form>
        {dryRun && (
          <p className="mt-3 text-sm text-gray-400">
            A dry run uses the real portal session, may generate/download
            reports, and saves local evidence plus job history. It never inserts
            or updates the imported payment, order or advertising tables, and
            does not upload files to S3. One-time tests are separate from the
            weekly schedule; if the laptop is offline, the test runs when its
            worker is available.
          </p>
        )}
        {dates.startDate &&
          dates.endDate &&
          dates.startDate > dates.endDate && (
            <p className="mt-3 text-sm text-red-300">
              The end date must be on or after the start date.
            </p>
          )}
        {rangeDays > 31 && (
          <p className="mt-3 text-sm text-red-300">
            Choose a range of no more than 31 days.
          </p>
        )}
      </section>

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="alerts-heading"
      >
        <h2 id="alerts-heading" className="text-lg font-semibold">
          Alerts{activeAlerts.length > 0 ? ` (${activeAlerts.length})` : ""}
        </h2>
        <p className="mt-2 text-xs text-gray-400">
          Alerts stay visible even when email delivery is blocked. Manage
          recipients and check delivery status in Email notifications above.
        </p>
        {!dashboard ? (
          <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
        ) : activeAlerts.length === 0 ? (
          <p className="mt-3 text-sm text-gray-400">
            No unacknowledged alerts.
          </p>
        ) : (
          <ul className="mt-4 space-y-4">
            {activeAlerts.map((alert) => (
              <li
                key={alert.id}
                className="rounded-lg border border-amber-700 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {alert.kind.replaceAll("_", " ")}
                    </p>
                    <p className="mt-1 break-words text-sm">{alert.message}</p>
                    <p className="mt-2 break-all text-xs text-gray-400">
                      {timestamp(alert.createdAt)}
                      {alert.runId ? ` · Run ${alert.runId}` : ""}
                    </p>
                  </div>
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      void request(
                        "acknowledge",
                        { alertId: alert.id },
                        `acknowledge:${alert.id}`,
                      )
                    }
                    className="text-sm underline disabled:opacity-50"
                  >
                    {busy === `acknowledge:${alert.id}`
                      ? "Acknowledging…"
                      : "Acknowledge"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="runs-heading"
      >
        <h2 id="runs-heading" className="text-lg font-semibold">
          Run history and progress
        </h2>
        {!dashboard ? (
          <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
        ) : dashboard.runs.length === 0 ? (
          <p className="mt-3 text-sm text-gray-400">No staging runs yet.</p>
        ) : (
          <ul className="mt-4 space-y-4">
            {dashboard.runs.map((run) => (
              <li
                key={run.id}
                className="rounded-lg border border-gray-700 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {run.startDate} → {run.endDate}{" "}
                      <span className="ml-2 font-normal text-gray-400">
                        {run.dryRun
                          ? "DRY RUN · no financial import"
                          : run.trigger.replaceAll("_", " ")}
                      </span>
                    </p>
                    <p className="mt-1 break-all text-xs text-gray-400">
                      Run {run.id}
                    </p>
                  </div>
                  <span
                    className={`rounded-full border px-3 py-1 text-xs ${run.status === "succeeded" ? "border-green-700 text-green-300" : ["failed", "needs_review", "needs_verification"].includes(run.status) ? "border-amber-600 text-amber-300" : "border-gray-600"}`}
                  >
                    {run.status.replaceAll("_", " ")}
                  </span>
                </div>
                <p className="mt-3 text-sm">
                  {run.completedPayments}
                  {run.paymentCount === null
                    ? " payments completed"
                    : ` of ${run.paymentCount} payments completed`}{" "}
                  · {run.orderCount} orders
                </p>
                {run.paymentCount !== null && run.paymentCount > 0 && (
                  <progress
                    aria-label={`Payments completed for run ${run.id}`}
                    value={Math.min(run.completedPayments, run.paymentCount)}
                    max={run.paymentCount}
                    className="mt-2 h-2 w-full accent-green-500"
                  />
                )}
                {run.status === "queued" && (
                  <p className="mt-2 text-xs text-gray-400">
                    {run.notBefore
                      ? `Scheduled for ${new Date(run.notBefore).toLocaleString("en-US", { timeZone: run.scheduleTimezone || timezone })} (${run.scheduleTimezone || timezone}).`
                      : "Waiting for the staging worker."}
                  </p>
                )}
                {run.status === "running" && run.paymentCount === null && (
                  <p className="mt-2 text-xs text-gray-400">
                    Discovering payments and preparing import…
                  </p>
                )}
                {run.error && (
                  <p className="mt-3 break-words text-sm text-amber-300">
                    {run.error}
                  </p>
                )}
                {run.dryRun && run.result && (
                  <p className="mt-3 text-sm">
                    Validated {run.result.paymentsValidated} payments ·{" "}
                    {run.result.ordersValidated} orders ·{" "}
                    {amount(run.result.totalPayments)}. Financial records
                    unchanged.
                  </p>
                )}
                {run.dryRun && run.status === "queued" && (
                  <button
                    className={`mt-3 ${buttonClass}`}
                    disabled={!!busy}
                    onClick={() =>
                      void request(
                        "cancel-dry-run",
                        { runId: run.id },
                        `cancel:${run.id}`,
                      )
                    }
                  >
                    Cancel dry run
                  </button>
                )}
                {run.status === "needs_verification" && (
                  <p className="mt-3 text-sm text-amber-300">
                    Reconnect the shared account above, then resume this run.
                  </p>
                )}
                {run.status === "needs_review" && (
                  <p className="mt-3 text-sm text-amber-300">
                    Review the payment reconciliation and resolve its reported
                    issue before resuming.
                  </p>
                )}
                <p className="mt-3 text-xs text-gray-400">
                  Created {timestamp(run.createdAt)} · Started{" "}
                  {timestamp(run.startedAt)} · Finished{" "}
                  {timestamp(run.finishedAt)}
                </p>
                {["needs_verification", "needs_review", "failed"].includes(
                  run.status,
                ) && (
                  <button
                    disabled={
                      !!busy ||
                      (run.status === "needs_verification" &&
                        status !== "connected")
                    }
                    onClick={() =>
                      void request(
                        "resume",
                        { runId: run.id },
                        `resume:${run.id}`,
                      )
                    }
                    className={`mt-4 ${buttonClass}`}
                  >
                    {busy === `resume:${run.id}` ? "Queuing…" : "Resume run"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="payments-heading"
      >
        <h2 id="payments-heading" className="text-lg font-semibold">
          Imported staging payments
        </h2>
        {!dashboard ? (
          <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
        ) : dashboard.payments.length === 0 ? (
          <p className="mt-3 text-sm text-gray-400">
            No payments imported into staging PostgreSQL yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-600 text-xs text-gray-400">
                <tr>
                  <th scope="col" className="py-3 pr-4">
                    Payment
                  </th>
                  <th scope="col" className="px-3 py-3">
                    Sent on
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Amount
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Orders
                  </th>
                  <th scope="col" className="py-3 pl-3">
                    Imported / updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {dashboard.payments.map((payment) => (
                  <tr
                    key={payment.paymentId}
                    className="border-b border-gray-800"
                  >
                    <td className="py-3 pr-4">
                      <span className="block">
                        {payment.name || payment.paymentId}
                      </span>
                      <span className="text-xs text-gray-400">
                        {payment.paymentId}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      {payment.sentOn}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                      {amount(payment.amount)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {payment.orderCount}
                    </td>
                    <td className="whitespace-nowrap py-3 pl-3 text-gray-400">
                      {timestamp(payment.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <style jsx>{`
        main {
          max-width: 1200px;
          margin: 0 auto;
          padding: 28px 24px 48px;
          color: var(--default-text-color);
          font-size: 14px;
        }
        h1 {
          margin: 0;
          font-size: 28px;
          font-weight: 600;
        }
        h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 600;
        }
        p {
          margin-bottom: 0;
          line-height: 1.6;
        }
        section {
          min-width: 0;
          padding: 24px;
          border: 1px solid var(--default-border);
          border-radius: 12px;
          background: var(--custom-white);
        }
        .grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
        }
        .operations-grid {
          gap: 24px;
        }
        .flex {
          display: flex;
          gap: 10px;
        }
        .flex-wrap {
          flex-wrap: wrap;
        }
        .items-center {
          align-items: center;
        }
        .items-start {
          align-items: flex-start;
        }
        .items-end {
          align-items: flex-end;
        }
        .justify-between {
          justify-content: space-between;
        }
        .block {
          display: block;
        }
        .text-sm {
          font-size: 14px;
        }
        .text-xs {
          font-size: 12px;
        }
        .text-gray-400 {
          color: var(--text-muted, #94a3b8);
        }
        .text-amber-300 {
          color: #d99a28;
        }
        .text-green-300 {
          color: #36a76b;
        }
        .text-red-300 {
          color: #e66060;
        }
        .font-semibold {
          font-weight: 600;
        }
        .mt-1 {
          margin-top: 4px;
        }
        .mt-2 {
          margin-top: 8px;
        }
        .mt-3 {
          margin-top: 12px;
        }
        .mt-4 {
          margin-top: 16px;
        }
        .mt-5 {
          margin-top: 20px;
        }
        .mt-6 {
          margin-top: 24px;
        }
        .mt-8 {
          margin-top: 32px;
        }
        .ml-2 {
          margin-left: 8px;
        }
        .ml-3 {
          margin-left: 12px;
        }
        .space-y-4 > * + * {
          margin-top: 16px;
        }
        .border-t {
          border-top: 1px solid var(--default-border);
          padding-top: 20px;
        }
        label {
          display: block;
          line-height: 1.5;
        }
        input:not([type="checkbox"]),
        textarea,
        select {
          display: block;
          width: 100%;
          min-width: 0;
          margin-top: 8px;
          padding: 10px 12px;
          border: 1px solid var(--default-border);
          border-radius: 8px;
          background: var(--form-control-bg, var(--custom-white));
          color: var(--default-text-color);
          font: inherit;
        }
        input[type="checkbox"] {
          width: 16px;
          height: 16px;
          margin: 0;
          flex-shrink: 0;
        }
        option {
          color: var(--default-text-color);
          background: var(--custom-white);
        }
        button {
          border: 1px solid var(--primary-color);
          border-radius: 8px;
          padding: 10px 16px;
          background: var(--primary-color);
          color: white;
          font: inherit;
          line-height: 1.4;
        }
        button:disabled {
          opacity: 0.5;
          cursor: default;
        }
        button.underline {
          padding: 0;
          border: 0;
          background: transparent;
          color: var(--text-muted, #94a3b8);
          text-decoration: underline;
        }
        button:focus-visible,
        input:focus-visible,
        select:focus-visible {
          outline: 2px solid var(--primary-color);
          outline-offset: 3px;
        }
        .rounded-full {
          display: inline-block;
          padding: 4px 10px;
          border: 1px solid var(--default-border);
          border-radius: 999px;
          font-size: 12px;
        }
        [role="alert"],
        [role="status"] {
          padding: 12px 16px;
          border: 1px solid var(--default-border);
          border-radius: 8px;
        }
        ul {
          list-style: none;
          padding: 0;
          margin-bottom: 0;
        }
        li {
          padding: 16px;
          border: 1px solid var(--default-border);
          border-radius: 8px;
        }
        li + li {
          margin-top: 12px;
        }
        .break-all,
        .break-words {
          overflow-wrap: anywhere;
        }
        progress {
          display: block;
          width: 100%;
          height: 8px;
          accent-color: #36a76b;
        }
        .overflow-x-auto {
          overflow-x: auto;
        }
        table {
          width: 100%;
          border-collapse: collapse;
        }
        th,
        td {
          padding: 12px;
          text-align: left;
          border-bottom: 1px solid var(--default-border);
        }
        th:first-child,
        td:first-child {
          padding-left: 0;
        }
        th:last-child,
        td:last-child {
          padding-right: 0;
        }
        .text-right {
          text-align: right;
        }
        .tabular-nums {
          font-variant-numeric: tabular-nums;
        }
        .whitespace-nowrap {
          white-space: nowrap;
        }
        @media (max-width: 800px) {
          main {
            padding: 20px 12px 32px;
          }
          .operations-grid {
            grid-template-columns: minmax(0, 1fr);
          }
          section {
            padding: 20px;
          }
        }
        @media (max-width: 480px) {
          .grid {
            grid-template-columns: minmax(0, 1fr);
          }
          form.flex > label {
            width: 100%;
          }
        }
      `}</style>
    </main>
  );
}
EzcaterConnection.layout = "ContentLayout";
export default EzcaterConnection;
