import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { buttonClass, timezone } from "../constants";
import { timestamp, amount } from "../utils/formatters";

type Props = Pick<
  EzcaterDashboardState,
  "dashboard" | "status" | "busy" | "request"
>;

export function RunHistory({ dashboard, status, busy, request }: Props) {
  return (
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
            <li key={run.id} className="rounded-lg border border-gray-700 p-4">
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
  );
}
