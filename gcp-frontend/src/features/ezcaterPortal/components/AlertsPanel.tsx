import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { timestamp } from "../utils/formatters";

type Props = Pick<
  EzcaterDashboardState,
  "dashboard" | "activeAlerts" | "busy" | "request"
>;

export function AlertsPanel({ dashboard, activeAlerts, busy, request }: Props) {
  return (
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
        <p className="mt-3 text-sm text-gray-400">No unacknowledged alerts.</p>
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
  );
}
