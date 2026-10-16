import type { FiscalHorizon, FiscalPeriod } from "./fiscalPeriods";
import { formatDate } from "./utils";
import styles from "./FiscalRangeSummary.module.css";

type Range = { start: string; end: string };

function dayCount(range: Range) {
  return (Date.parse(range.end) - Date.parse(range.start)) / 86_400_000 + 1;
}

export function FiscalRangeSummary({
  period,
  periods,
  horizon,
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
  const toDate = range.end < periods[periods.length - 1].end;
  const quarter = Math.ceil(period.number / 3);
  const comparisonScope =
    horizon === "quarter"
      ? `Q${quarter}${toDate ? " to date" : ""}`
      : horizon === "year"
        ? toDate
          ? "YTD"
          : "full year"
        : `P${period.number}`;
  const days = dayCount(range);
  const previousDays = comparison ? dayCount(comparison) : null;
  return (
    <div className={styles.summary}>
      <p className={styles.scope} aria-live="polite" aria-atomic="true">
        <strong>{label}</strong>
        <span aria-hidden="true">·</span>
        <span>
          {formatDate(range.start)} – {formatDate(range.end)} · CT
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {comparison
            ? `vs FY${period.year - 1} ${comparisonScope} · ${formatDate(comparison.start)} – ${formatDate(comparison.end)} · ${days === previousDays ? `same ${days} ${days === 1 ? "day" : "days"}` : `${days} vs ${previousDays} days`}`
            : loading
              ? "Loading comparison…"
              : "Comparison unavailable"}
        </span>
      </p>
    </div>
  );
}
