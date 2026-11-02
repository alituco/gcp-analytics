import type { Dashboard } from "../api/types";
import { timestamp, amount } from "../utils/formatters";
import { weekdays, timezone } from "../constants";
import { scrapeSummary } from "../utils/scrapeSummary";
import { workerAvailable, workerLabel } from "../utils/dashboardPolling";
import styles from "./EzcaterOperationsDashboard.module.css";

export function ScrapeOverview({
  dashboard,
  status,
  open,
}: {
  dashboard: Dashboard;
  status: string;
  open: (page: string) => void;
}) {
  const { last, queued } = scrapeSummary(dashboard.runs);
  const alerts = dashboard.alerts.filter((a) => !a.resolvedAt);
  return (
    <>
      <div className={styles.summary}>
        <section>
          <span className={styles.eyebrow}>Connection</span>
          <strong className={styles.metric}>
            {status.replaceAll("_", " ")}
          </strong>
          <span className={styles.muted}>
            {workerAvailable(dashboard.worker)
              ? `Worker ${workerLabel(dashboard.worker).toLowerCase()}`
              : "Worker offline · scrapes paused"}
          </span>
          <button className="underline mt-4" onClick={() => open("connection")}>
            {status === "verification_required"
              ? "Enter verification code"
              : status === "browser_attention_required"
                ? "Browser needs attention"
                : "Manage connection"}
          </button>
        </section>
        <section>
          <span className={styles.eyebrow}>Last scrape</span>
          <strong className={styles.metric}>
            {last
              ? timestamp(last.startedAt || last.createdAt)
              : "No scrapes yet"}
          </strong>
          <span className={styles.muted}>
            {last
              ? `Payments sent ${last.startDate} – ${last.endDate}`
              : "Dry runs appear in history."}
          </span>
        </section>
        <section>
          <span className={styles.eyebrow}>Next scrape</span>
          <strong className={styles.metric}>
            {queued
              ? queued.notBefore
                ? timestamp(queued.notBefore)
                : "Queued"
              : dashboard.settings.enabled
                ? `${weekdays[dashboard.settings.weekday]} · ${dashboard.settings.timeLocal}`
                : "Not scheduled"}
          </strong>
          <span className={styles.muted}>
            {queued
              ? timezone
              : dashboard.settings.enabled
                ? `Weekly · ${dashboard.settings.timezone}`
                : "Automatic scraping is off"}
          </span>
          <button className="underline mt-4" onClick={() => open("settings")}>
            Edit schedule
          </button>
        </section>
      </div>
      <section className="mt-6">
        <div className="flex flex-wrap justify-between items-center">
          <h2>Latest result</h2>
          <button className="underline" onClick={() => open("history")}>
            View history
          </button>
        </div>
        {last ? (
          <>
            <strong className={styles.metric}>
              {last.status === "succeeded"
                ? "Successful"
                : last.status.replaceAll("_", " ")}
            </strong>
            <p className="text-sm">
              {last.completedPayments}
              {last.paymentCount === null ? "" : ` / ${last.paymentCount}`}{" "}
              payments · {last.orderCount} orders
              {last.result ? ` · ${amount(last.result.totalPayments)}` : ""}
            </p>
            {last.status === "running" &&
              last.paymentCount !== null &&
              last.paymentCount > 0 && (
                <progress
                  className="mt-3"
                  aria-label="Scrape progress"
                  value={last.completedPayments}
                  max={last.paymentCount}
                />
              )}
            {last.error && (
              <p role="alert" className="mt-3 text-red-300">
                {last.error}
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-gray-400">No imports yet.</p>
        )}
      </section>
      {!!alerts.length && (
        <button className="mt-4" onClick={() => open("history")}>
          {alerts.length} unresolved alert{alerts.length === 1 ? "" : "s"}
        </button>
      )}
      <p className="mt-4 text-xs text-gray-400">Times: {timezone}</p>
    </>
  );
}
