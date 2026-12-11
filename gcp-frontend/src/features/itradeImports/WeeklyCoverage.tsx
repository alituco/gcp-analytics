import { accessFetch } from "@/src/lib/access/client";
import { useEffect, useState } from "react";

import { withBase } from "@/src/lib/api/client";
import styles from "./ItradeImports.module.css";

type Coverage = {
  asOf: string;
  weeks: {
    weekStart: string;
    weekEnd: string;
    rowCount: number;
    dayCount: number;
  }[];
};

const monthDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const number = new Intl.NumberFormat("en-US");

function shortDate(iso: string) {
  return monthDay.format(new Date(iso + "T00:00:00Z"));
}

export function WeeklyCoverage() {
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await accessFetch(
          withBase("/api/admin/itrade/coverage"),
          {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) throw new Error();
        const data: Coverage = await response.json();
        if (!controller.signal.aborted) setCoverage(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  return (
    <section className={styles.panel} aria-labelledby="purchase-coverage">
      <div className={styles.coverageHeading}>
        <h2 id="purchase-coverage">Last 12 weeks of purchases</h2>
        {coverage && (
          <span>
            {coverage.weeks.filter((week) => week.rowCount > 0).length} of 12
            weeks have data
          </span>
        )}
      </div>
      <p>Weeks are based on purchase dates. Check weeks with no data first.</p>
      {failed ? (
        <div className={styles.coverageError} role="status">
          Couldn’t load purchase coverage.
          <button
            className="btn btn-outline-primary btn-sm"
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt((previous) => previous + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : coverage ? (
        <ul className={styles.weeks} aria-label="Purchase coverage by week">
          {coverage.weeks.map(({ weekStart, weekEnd, rowCount, dayCount }) => {
            const current =
              weekStart <= coverage.asOf && coverage.asOf <= weekEnd;
            return (
              <li key={weekStart} className={styles.week}>
                <strong>
                  {shortDate(weekStart)} – {shortDate(weekEnd)}
                </strong>
                <span
                  className={
                    rowCount ? styles.hasPurchases : styles.noPurchases
                  }
                >
                  {rowCount
                    ? number.format(rowCount) +
                      (rowCount === 1 ? " row" : " rows")
                    : "No data"}
                </span>
                <small>
                  {current && "This week"}
                  {current && dayCount > 0 && " · "}
                  {dayCount > 0 &&
                    dayCount +
                      (dayCount === 1 ? " purchase day" : " purchase days")}
                </small>
              </li>
            );
          })}
        </ul>
      ) : (
        <div
          className={styles.weeks}
          aria-label="Loading purchase coverage"
          role="status"
          aria-busy="true"
        >
          {Array.from({ length: 12 }, (_, index) => (
            <div
              key={index}
              className={styles.weekSkeleton}
              aria-hidden="true"
            />
          ))}
        </div>
      )}
    </section>
  );
}
