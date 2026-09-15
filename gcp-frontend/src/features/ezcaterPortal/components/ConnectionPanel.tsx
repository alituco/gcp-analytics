import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, inputClass } from "../constants";
import { timestamp } from "../utils/formatters";

type Props = Pick<
  EzcaterDashboardState,
  | "accountLabel"
  | "dashboard"
  | "status"
  | "busy"
  | "request"
  | "code"
  | "setCode"
  | "remember"
  | "setRemember"
>;

export function ConnectionPanel({
  accountLabel,
  dashboard,
  status,
  busy,
  request,
  code,
  setCode,
  remember,
  setRemember,
}: Props) {
  return (
    <section
      className="rounded-xl border border-gray-700 p-6"
      aria-labelledby="connection-heading"
      aria-busy={busy === "start" || busy === "verify" || busy === "disconnect"}
    >
      <h2 id="connection-heading" className="text-lg font-semibold">
        {accountLabel} connection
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
          challenge, complete sign-in with the existing secure browser helper on
          the staging worker machine, then return here. Never paste cookies,
          passwords, or browser session data into this page.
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
                ? `Reconnect ${accountLabel}`
                : `Connect ${accountLabel}`}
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
            Email verification code for {accountLabel}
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
            Verification may be needed again before 30 days. Codes are cleared
            after submission; connection credentials and session cookies stay on
            the backend.
          </p>
          <button disabled={!!busy || code.length < 4} className={buttonClass}>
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
            : `Clear ${accountLabel} staging connection`}
        </button>
      )}
    </section>
  );
}
