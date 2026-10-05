import { changeText, formatMoney, percentChange } from "./utils";
import styles from "./DbacSalesDashboard.module.css";

export function Delta({
  value,
  previous,
  inverse = false,
}: {
  value: number | null | undefined;
  previous: number | null | undefined;
  inverse?: boolean;
}) {
  const delta = percentChange(value, previous);
  if (delta == null)
    return (
      <span className={styles.muted} title="Comparison unavailable">
        —
      </span>
    );
  return (
    <span
      className={
        delta == null || delta === 0
          ? styles.muted
          : delta > 0 !== inverse
            ? styles.positive
            : styles.negative
      }
    >
      {changeText(value, previous)}
    </span>
  );
}

export function HeroAmount({
  value,
  currency,
}: {
  value: number | null;
  currency: string | null;
}) {
  const text = formatMoney(value, currency);
  const parts = text.match(/^([^\d]*)([\d,]+)(\.\d+)?(.*)$/);
  return (
    <div className={styles.heroValue} aria-label={text}>
      {parts ? (
        <>
          <span className={styles.heroCurrency}>{parts[1]}</span>
          <span>{parts[2]}</span>
          <span className={styles.heroDecimals}>
            {parts[3]}
            {parts[4]}
          </span>
        </>
      ) : (
        text
      )}
    </div>
  );
}

export function SalesChange({
  value,
  previous,
  currency,
}: {
  value: number | null;
  previous: number | null | undefined;
  currency: string | null;
}) {
  const change = percentChange(value, previous);
  if (change == null || value == null || previous == null)
    return <span className={styles.muted}>Comparison unavailable</span>;
  return (
    <span
      className={
        change === 0
          ? styles.muted
          : change > 0
            ? styles.positive
            : styles.negative
      }
    >
      {change === 0 ? "—" : change > 0 ? "▲" : "▼"}{" "}
      {formatMoney(Math.abs(value - previous), currency)} (
      {change > 0 ? "+" : ""}
      {change.toFixed(1)}%)
    </span>
  );
}
