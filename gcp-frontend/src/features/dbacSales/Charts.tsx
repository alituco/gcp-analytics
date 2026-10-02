import { useEffect, useId, useRef, useState } from "react";
import type { DbacItem } from "./types";
import {
  formatDate,
  formatMoney,
  formatQuantity,
  itemLabel,
  type ItemMetric,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

export type ChartPoint = {
  date: string;
  comparisonDate: string | null;
  value: number | null;
  comparison: number | null;
};

function path(
  points: ChartPoint[],
  key: "value" | "comparison",
  x: (i: number) => number,
  y: (n: number) => number,
): string {
  let result = "",
    connected = false;
  points.forEach((p, i) => {
    const n = p[key];
    if (n == null || !Number.isFinite(n)) {
      connected = false;
      return;
    }
    result += `${connected ? "L" : "M"}${x(i).toFixed(2)},${y(n).toFixed(2)} `;
    connected = true;
  });
  return result;
}

export function TrendChart({
  points,
  metric = "netSales",
  currency,
  comparisonLabel,
  label,
}: {
  points: ChartPoint[];
  metric?: ItemMetric;
  currency: string | null;
  comparisonLabel: string;
  label: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [width, setWidth] = useState(800);
  const containerRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const height = width < 600 ? 220 : 250,
    top = 22,
    bottom = 28;
  const values = points
    .flatMap((p) => [p.value, p.comparison])
    .filter((n): n is number => n != null && Number.isFinite(n));
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values),
    span = max - min || 1;
  const x = (index: number) =>
    points.length <= 1
      ? width / 2
      : (index / (points.length - 1)) * (width - 16) + 8;
  const y = (n: number) => top + ((max - n) / span) * (height - top - bottom);
  const selected =
    active == null ? null : points[Math.min(active, points.length - 1)];
  const fmt = (n: number | null) =>
    metric === "quantity" ? formatQuantity(n) : formatMoney(n, currency);
  const hasComparison = points.some((p) => p.comparison != null);
  const hasValues = points.length > 0 && values.length > 0;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () =>
      setWidth(
        Math.max(280, Math.round(container.getBoundingClientRect().width)),
      );
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [hasValues]);
  if (!points.length || !values.length)
    return (
      <div className={styles.emptyChart}>
        No {metric === "quantity" ? "quantity" : "sales"} data for this
        selection.
      </div>
    );
  return (
    <div ref={containerRef} className={styles.chart}>
      <div className={styles.legend}>
        <span>
          <i className={styles.currentKey} />
          Current period
        </span>
        {hasComparison && (
          <span>
            <i className={styles.comparisonKey} />
            {comparisonLabel}
          </span>
        )}
      </div>
      <p id={`${id}-help`} className={styles.srOnly}>
        Use left and right arrows to inspect dates. Home and End jump to the
        first and last date.
      </p>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        tabIndex={0}
        role="img"
        aria-label={label}
        aria-describedby={`${id}-help`}
        className={styles.trendSvg}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const fraction = (event.clientX - rect.left) / rect.width;
          setActive(
            Math.max(
              0,
              Math.min(
                points.length - 1,
                Math.round(fraction * (points.length - 1)),
              ),
            ),
          );
        }}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(points.length - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          setActive((index) =>
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? points.length - 1
                : Math.max(
                    0,
                    Math.min(
                      points.length - 1,
                      (index ?? points.length - 1) +
                        (event.key === "ArrowLeft" ? -1 : 1),
                    ),
                  ),
          );
        }}
      >
        {[0, 0.5, 1].map((f) => (
          <line
            key={f}
            x1="0"
            x2={width}
            y1={top + f * (height - top - bottom)}
            y2={top + f * (height - top - bottom)}
            className={styles.gridLine}
          />
        ))}
        <line
          x1="0"
          x2={width}
          y1={y(0)}
          y2={y(0)}
          className={styles.zeroLine}
        />
        {hasComparison && (
          <path
            d={path(points, "comparison", x, y)}
            className={styles.comparisonLine}
          />
        )}
        <path d={path(points, "value", x, y)} className={styles.currentLine} />
        {points.length === 1 && points[0].value != null && (
          <circle
            cx={x(0)}
            cy={y(points[0].value)}
            r="4"
            className={styles.currentDot}
          />
        )}
        {points.length === 1 && points[0].comparison != null && (
          <circle
            cx={x(0)}
            cy={y(points[0].comparison)}
            r="4"
            className={styles.comparisonDot}
          />
        )}
        {selected && active != null && (
          <g>
            <line
              x1={x(active)}
              x2={x(active)}
              y1={top}
              y2={height - bottom}
              className={styles.cursorLine}
            />
            {selected.value != null && (
              <circle
                cx={x(active)}
                cy={y(selected.value)}
                r="4"
                className={styles.currentDot}
              />
            )}
            {selected.comparison != null && (
              <circle
                cx={x(active)}
                cy={y(selected.comparison)}
                r="3"
                className={styles.comparisonDot}
              />
            )}
          </g>
        )}
        <text x="0" y={height - 4} className={styles.axisText}>
          {formatDate(points[0].date)}
        </text>
        <text
          x={width}
          y={height - 4}
          textAnchor="end"
          className={styles.axisText}
        >
          {formatDate(points[points.length - 1].date)}
        </text>
        {[...new Set([max, (max + min) / 2, min])].map((n) => (
          <text key={n} x="0" y={y(n) - 8} className={styles.axisText}>
            {fmt(n)}
          </text>
        ))}
      </svg>
      <div className={styles.readout} aria-live="polite">
        {selected ? (
          <>
            <strong>{formatDate(selected.date)}</strong> · {fmt(selected.value)}
            {hasComparison && (
              <>
                {" "}
                ·{" "}
                {selected.comparisonDate
                  ? formatDate(selected.comparisonDate)
                  : comparisonLabel}
                : {fmt(selected.comparison)}
              </>
            )}
          </>
        ) : (
          "Hover or focus the chart to inspect values."
        )}
      </div>
    </div>
  );
}

export function RankedItemBars({
  items,
  metric,
  currency,
  showComparison,
  onSelect,
}: {
  items: DbacItem[];
  metric: ItemMetric;
  currency: string | null;
  showComparison: boolean;
  onSelect: (id: string) => void;
}) {
  const value = (item: DbacItem, comparison = false) =>
    metric === "quantity"
      ? comparison
        ? item.comparisonQuantity
        : item.quantity
      : comparison
        ? item.comparisonNetSales
        : item.netSales;
  const ranked = [...items].sort(
    (a, b) =>
      (value(b) ?? -Infinity) - (value(a) ?? -Infinity) ||
      itemLabel(a).localeCompare(itemLabel(b)),
  );
  const values = ranked
    .flatMap((item) => [value(item), showComparison ? value(item, true) : null])
    .filter((n): n is number => n != null);
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values),
    span = max - min || 1;
  const zero = (-min / span) * 100;
  const fmt = (n: number | null) =>
    metric === "quantity" ? formatQuantity(n) : formatMoney(n, currency);
  const fill = (n: number | null, comparison: boolean) =>
    n == null ? null : (
      <span
        className={
          comparison
            ? styles.comparisonBar
            : n < 0
              ? styles.negativeBar
              : styles.currentBar
        }
        style={{
          left: `${((Math.min(0, n) - min) / span) * 100}%`,
          width: `${(Math.abs(n) / span) * 100}%`,
        }}
      />
    );
  return (
    <div className={styles.itemBars}>
      <div className={styles.legend}>
        <span>
          <i className={styles.currentKey} />
          Current period
        </span>
        {showComparison && (
          <span>
            <i className={styles.comparisonKey} />
            Same period last year
          </span>
        )}
      </div>
      <div className={styles.barHeader}>
        <span>Item / variant</span>
        <span>{metric === "quantity" ? "Quantity" : "Net sales"}</span>
        <span>Current{showComparison ? " / LY" : ""}</span>
      </div>
      {ranked.map((item) => (
        <button
          key={item.id}
          className={styles.barRow}
          onClick={() => onSelect(item.id)}
          aria-label={`${itemLabel(item)}: ${fmt(value(item))}${showComparison ? `; last year ${fmt(value(item, true))}` : ""}. View trend.`}
        >
          <span className={styles.barName}>
            {item.title}
            <small>
              {[
                item.variantTitle === "Default Title"
                  ? null
                  : item.variantTitle,
                item.sku,
              ]
                .filter(Boolean)
                .join(" · ") || "No SKU captured"}
            </small>
          </span>
          <span className={styles.barTracks}>
            <span className={styles.barTrack}>
              <i className={styles.barZero} style={{ left: `${zero}%` }} />
              {fill(value(item), false)}
            </span>
            {showComparison && (
              <span className={styles.barTrack}>
                <i className={styles.barZero} style={{ left: `${zero}%` }} />
                {fill(value(item, true), true)}
              </span>
            )}
          </span>
          <span className={styles.barValues}>
            {fmt(value(item))}
            {showComparison && <small>{fmt(value(item, true))}</small>}
          </span>
        </button>
      ))}
      {!ranked.length && (
        <p className={styles.empty}>No items match this selection.</p>
      )}
    </div>
  );
}
