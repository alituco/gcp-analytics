import type { FiscalHorizon, FiscalPeriod } from "./fiscalPeriods";
import styles from "./FiscalRangeSummary.module.css";

type Range = { start: string; end: string };

function dayCount(range: Range) {
  return (Date.parse(range.end) - Date.parse(range.start)) / 86_400_000 + 1;
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
function formatRange(range: Range) {
  return dateFormat.formatRange(new Date(range.start), new Date(range.end));
}

export function FiscalRangeSummary({
  range,
  label,
  comparison,
  loading,
}: {
  period: FiscalPeriod;
  periods: FiscalPeriod[];
  horizon: FiscalHorizon;
  range: Range;
  label: string;
  comparison: Range | null;
  loading: boolean;
}) {
  const days = dayCount(range);
  const previousDays = comparison ? dayCount(comparison) : null;
  return (
    <div className={styles.summary}>
      <p className={styles.scope} aria-live="polite" aria-atomic="true">
        <span className={styles.heading}>
          <strong>{label}</strong>
          <span className={styles.meta}>
            {comparison &&
              (days === previousDays
                ? `${days} ${days === 1 ? "day" : "days"} each · `
                : `${days} vs ${previousDays} days · `)}
            CT
          </span>
        </span>
        <span className={styles.ranges}>
          <span className={styles.range}>
            <span>This year</span>
            <span className={styles.dates}>{formatRange(range)}</span>
          </span>
          {comparison ? (
            <span className={styles.comparison}>
              <span className={styles.separator} aria-hidden="true">
                vs
              </span>
              <span className={styles.range}>
                <span>Last year</span>
                <span className={styles.dates}>{formatRange(comparison)}</span>
              </span>
            </span>
          ) : (
            <span className={styles.meta}>
              {loading ? "Loading comparison…" : "Comparison unavailable"}
            </span>
          )}
        </span>
      </p>
    </div>
  );
}
