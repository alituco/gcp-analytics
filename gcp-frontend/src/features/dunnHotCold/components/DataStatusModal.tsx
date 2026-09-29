import { useCallback, useEffect, useMemo, useState } from "react";

import {
  fetchHotColdDataStatus,
  refreshHotColdWeek,
} from "../api/dunnHotColdApi";
import type { HotColdDataStatus, HotColdRefreshRun } from "../api/types";
import { formatWeekRange } from "../utils/metrics";
import styles from "./DunnHotColdDashboard.module.css";

function formatTimestamp(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Chicago",
    timeZoneName: "short",
  }).format(new Date(value));
}

function runLabel(run: HotColdRefreshRun): string {
  if (run.status === "succeeded" && run.publishedAt) return "Published";
  if (run.status === "succeeded") return "Succeeded";
  if (run.status === "failed") return "Failed";
  return "Running";
}

export function DataStatusModal({
  open,
  onClose,
  onPublished,
}: {
  open: boolean;
  onClose: () => void;
  onPublished: () => void;
}) {
  const [data, setData] = useState<HotColdDataStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [weekStart, setWeekStart] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetchHotColdDataStatus();
      setData(response);
      setWeekStart(
        (current) => current || response.refreshableWeeks[0]?.weekStart || "",
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Unable to load status.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [load, open]);

  useEffect(() => {
    if (!open) {
      setConfirming(false);
      setSuccess(null);
      setError(null);
    }
  }, [open]);

  const latestRun = data?.recentRuns[0] ?? null;
  const selectedWeek = data?.refreshableWeeks.find(
    (week) => week.weekStart === weekStart,
  );
  const selectedPeriodKey = selectedWeek
    ? `${selectedWeek.fiscalYear}-P${selectedWeek.periodNumber}`
    : "";
  const periodOptions = useMemo(() => {
    const periods = new Map<
      string,
      { fiscalYear: number; periodNumber: number }
    >();
    for (const week of data?.refreshableWeeks ?? []) {
      const key = `${week.fiscalYear}-P${week.periodNumber}`;
      if (!periods.has(key)) {
        periods.set(key, {
          fiscalYear: week.fiscalYear,
          periodNumber: week.periodNumber,
        });
      }
    }
    return [...periods.entries()];
  }, [data?.refreshableWeeks]);
  const weekOptions = useMemo(
    () =>
      (data?.refreshableWeeks ?? []).filter(
        (week) =>
          `${week.fiscalYear}-P${week.periodNumber}` === selectedPeriodKey,
      ),
    [data?.refreshableWeeks, selectedPeriodKey],
  );
  const scheduleLabel = useMemo(() => {
    if (!data) return "Daily at 6:00 AM CT";
    const [hourText, minute] = data.schedule.time.split(":");
    const hour = Number(hourText);
    const clock = `${hour > 12 ? hour - 12 : hour || 12}:${minute || "00"} ${hour >= 12 ? "PM" : "AM"}`;
    return `${data.schedule.weekday === "Daily" ? "Daily" : `${data.schedule.weekday}s`} at ${clock} CT`;
  }, [data]);

  const runRefresh = async () => {
    if (!weekStart || refreshing) return;
    setRefreshing(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await refreshHotColdWeek(weekStart);
      const refreshedWeek = data?.refreshableWeeks.find(
        (week) => week.weekStart === result.weekStart,
      );
      setSuccess(
        `${refreshedWeek ? `P${refreshedWeek.periodNumber} W${refreshedWeek.weekNumber}` : "Selected week"} was published successfully.`,
      );
      setConfirming(false);
      await load();
      onPublished();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to refresh the week.",
      );
    } finally {
      setRefreshing(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !refreshing) onClose();
      }}
    >
      <section
        className={`${styles.modal} ${styles.statusModal}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="data-status-title"
      >
        <header>
          <div>
            <h2 id="data-status-title">Data status</h2>
            <p>Daily hot/cold publication and refresh controls.</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={refreshing}
            onClick={onClose}
          >
            <i className="ri-close-line" />
          </button>
        </header>

        {loading && !data ? (
          <div
            className={styles.statusLoading}
            aria-label="Loading data status"
          >
            <span />
            <span />
            <span />
          </div>
        ) : null}

        {data ? (
          <>
            <div className={styles.statusSummary}>
              <div>
                <span>Latest published week</span>
                <strong>
                  {data.latestPublication
                    ? formatWeekRange(
                        data.latestPublication.weekStart,
                        data.latestPublication.weekEnd,
                      )
                    : "No publication"}
                </strong>
                <small>
                  {data.latestPublication
                    ? `${data.latestPublication.isPartial ? `WTD through ${data.latestPublication.dataThrough} · ` : ""}Published ${formatTimestamp(data.latestPublication.publishedAt)}`
                    : "No week has been published."}
                </small>
              </div>
              <div>
                <span>Latest run</span>
                <strong className={latestRun ? styles[latestRun.status] : ""}>
                  {latestRun ? runLabel(latestRun) : "No runs"}
                </strong>
                <small>
                  {latestRun
                    ? `${formatWeekRange(latestRun.weekStart, latestRun.weekEnd)} · ${formatTimestamp(latestRun.finishedAt ?? latestRun.startedAt)}`
                    : scheduleLabel}
                </small>
              </div>
            </div>

            <section className={styles.manualRefresh}>
              <div>
                <strong>Refresh a week</strong>
                <small>Automatic refresh: {scheduleLabel}</small>
              </div>
              <div className={styles.refreshControls}>
                <label>
                  <span>Period</span>
                  <select
                    value={selectedPeriodKey}
                    disabled={refreshing || periodOptions.length === 0}
                    aria-label="Fiscal period to refresh"
                    onChange={(event) => {
                      const firstWeek = data.refreshableWeeks.find(
                        (week) =>
                          `${week.fiscalYear}-P${week.periodNumber}` ===
                          event.target.value,
                      );
                      setWeekStart(firstWeek?.weekStart ?? "");
                      setConfirming(false);
                    }}
                  >
                    {periodOptions.map(([key, period]) => (
                      <option value={key} key={key}>
                        FY{period.fiscalYear} · P{period.periodNumber}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Week</span>
                  <select
                    value={weekStart}
                    disabled={refreshing || weekOptions.length === 0}
                    aria-label="Fiscal week to refresh"
                    onChange={(event) => {
                      setWeekStart(event.target.value);
                      setConfirming(false);
                    }}
                  >
                    {weekOptions.map((week) => (
                      <option value={week.weekStart} key={week.weekStart}>
                        W{week.weekNumber} ·{" "}
                        {formatWeekRange(week.weekStart, week.weekEnd)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!weekStart || refreshing}
                  onClick={() => setConfirming(true)}
                >
                  Refresh week
                </button>
              </div>
              {confirming ? (
                <div className={styles.refreshConfirmation}>
                  <span>
                    This runs a paid Athena extraction and replaces the
                    published data for this week only after it succeeds.
                  </span>
                  <div>
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => setConfirming(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => void runRefresh()}
                    >
                      {refreshing ? "Refreshing…" : "Run refresh"}
                    </button>
                  </div>
                </div>
              ) : null}
            </section>

            <section className={styles.runHistory}>
              <div className={styles.runHistoryHeading}>
                <strong>Recent runs</strong>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void load()}
                >
                  <i className="ri-refresh-line" aria-hidden="true" />
                  Refresh status
                </button>
              </div>
              {data.recentRuns.length ? (
                <div className={styles.runList}>
                  {data.recentRuns.map((run) => (
                    <div key={run.id}>
                      <span
                        className={`${styles.runDot} ${styles[run.status]}`}
                      />
                      <span>
                        <strong>
                          {formatWeekRange(run.weekStart, run.weekEnd)}
                        </strong>
                        <small>
                          {run.triggerType} · {formatTimestamp(run.startedAt)}
                        </small>
                        {run.sourceRowCount != null ? (
                          <small>
                            {run.sourceRowCount.toLocaleString()} source rows ·{" "}
                            {(run.classifiedRowCount ?? 0).toLocaleString()}{" "}
                            classified
                            {run.unclassifiedRowCount != null
                              ? ` · ${run.unclassifiedRowCount.toLocaleString()} unclassified`
                              : ""}
                          </small>
                        ) : null}
                        {run.errorDetail ? <em>{run.errorDetail}</em> : null}
                      </span>
                      <b>{runLabel(run)}</b>
                    </div>
                  ))}
                </div>
              ) : (
                <p className={styles.noRuns}>No refresh runs recorded yet.</p>
              )}
            </section>
          </>
        ) : null}

        {error ? <div className={styles.statusError}>{error}</div> : null}
        {success ? <div className={styles.statusSuccess}>{success}</div> : null}
      </section>
    </div>
  );
}
