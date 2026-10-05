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
  variant = "items",
  direction = "up",
  onInspect,
  emptyMessage,
}: {
  points: ChartPoint[];
  metric?: ItemMetric;
  currency: string | null;
  comparisonLabel: string;
  label: string;
  variant?: "overview" | "items";
  direction?: "up" | "down" | "flat";
  onInspect?: (point: ChartPoint | null) => void;
  emptyMessage?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [width, setWidth] = useState(800);
  const containerRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const isOverview = variant === "overview";
  const overviewColor =
    direction === "down"
      ? "var(--danger, #ff5252)"
      : direction === "flat"
        ? "var(--dbac-muted, #8da0b5)"
        : "var(--dbac-accent, #00dc5a)";
  const comparisonValues = points
    .map((p) => p.comparison)
    .filter((n): n is number => n != null && Number.isFinite(n));
  const comparisonAverage = comparisonValues.length
    ? comparisonValues.reduce((sum, value) => sum + value, 0) /
      comparisonValues.length
    : null;
  const isMobile = width < 600;
  const height = isOverview ? (isMobile ? 220 : 280) : isMobile ? 240 : 300,
    top = isOverview ? 24 : 18,
    bottom = isOverview ? 8 : 32,
    left = isOverview ? 0 : metric === "quantity" ? 46 : 58,
    right = isOverview ? 0 : 16,
    plotWidth = width - left - right;
  const values = points
    .flatMap((p) => [p.value, p.comparison])
    .filter((n): n is number => n != null && Number.isFinite(n));
  const domainValues = values;
  const domainMin = Math.min(...domainValues),
    domainMax = Math.max(...domainValues),
    padding = isOverview ? (domainMax - domainMin || 1) * 0.06 : 0;
  const itemMin = Math.min(0, ...values),
    itemMax = Math.max(0, ...values),
    rawStep = (itemMax - itemMin || 1) / 4,
    magnitude = 10 ** Math.floor(Math.log10(rawStep)),
    unit = rawStep / magnitude,
    niceStep = Math.max(
      metric === "quantity" ? 1 : 0,
      (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * magnitude,
    );
  const min = isOverview
      ? domainMin - padding
      : Math.floor(itemMin / niceStep) * niceStep,
    max = isOverview
      ? domainMax + padding
      : Math.max(min + niceStep, Math.ceil(itemMax / niceStep) * niceStep),
    span = max - min || 1;
  const x = (index: number) =>
    points.length <= 1
      ? left + plotWidth / 2
      : left + (index / (points.length - 1)) * plotWidth;
  const y = (n: number) => top + ((max - n) / span) * (height - top - bottom);
  const activeIndex =
    active == null ? null : Math.max(0, Math.min(active, points.length - 1));
  const selected = activeIndex == null ? null : points[activeIndex];
  const inspectDate = selected?.date ?? null,
    inspectComparisonDate = selected?.comparisonDate ?? null,
    inspectValue = selected?.value ?? null,
    inspectComparison = selected?.comparison ?? null;
  const fmt = (n: number | null) =>
    metric === "quantity" ? formatQuantity(n) : formatMoney(n, currency);
  const tickLabel = (n: number) =>
    metric === "quantity"
      ? new Intl.NumberFormat("en-US", {
          notation: Math.abs(n) >= 10000 ? "compact" : "standard",
          maximumFractionDigits: 1,
        }).format(n)
      : formatMoney(
          n,
          currency,
          Math.abs(n) >= 10000,
          Number.isInteger(n) ? 0 : 2,
        );
  const itemTicks = Array.from(
    { length: Math.round(span / niceStep) + 1 },
    (_, index) => Number((min + index * niceStep).toPrecision(12)),
  );
  const dateTicks = [
    ...new Set(
      (isMobile ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((fraction) =>
        Math.round(fraction * (points.length - 1)),
      ),
    ),
  ];
  const longRange =
    points.length > 1 &&
    Date.parse(points[points.length - 1].date) - Date.parse(points[0].date) >
      365 * 86400000;
  const tickDate = (date: string) =>
    new Intl.DateTimeFormat("en-US", {
      month: "short",
      ...(longRange
        ? { year: "2-digit" as const }
        : { day: "numeric" as const }),
      timeZone: "UTC",
    }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
  const hasComparison = comparisonValues.length > 0;
  const hasValues = points.length > 0 && values.length > 0;
  useEffect(() => {
    if (!isOverview || !onInspect) return;
    onInspect(
      inspectDate == null
        ? null
        : {
            date: inspectDate,
            comparisonDate: inspectComparisonDate,
            value: inspectValue,
            comparison: inspectComparison,
          },
    );
  }, [
    isOverview,
    onInspect,
    inspectDate,
    inspectComparisonDate,
    inspectValue,
    inspectComparison,
  ]);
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
        {emptyMessage ??
          `No ${metric === "quantity" ? "quantity" : "sales"} data for this selection.`}
      </div>
    );
  return (
    <div
      ref={containerRef}
      className={`${styles.chart} ${isOverview ? styles.overviewChart : styles.itemTrendChart}`}
    >
      {!isOverview && (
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
      )}
      <p id={`${id}-help`} className={styles.srOnly}>
        Use left and right arrows to inspect dates. Home and End jump to the
        first and last date. Escape clears the selection.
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
          if (!rect.width) return;
          const svgX = ((event.clientX - rect.left) / rect.width) * width;
          const fraction = (svgX - left) / plotWidth;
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
          if (event.key === "Escape") {
            event.preventDefault();
            setActive(null);
            return;
          }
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
        {!isOverview && (
          <>
            {itemTicks.map((value) => (
              <line
                key={value}
                x1={left}
                x2={width - right}
                y1={y(value)}
                y2={y(value)}
                className={styles.gridLine}
              />
            ))}
          </>
        )}
        {isOverview && comparisonAverage != null && (
          <>
            <line
              x1="0"
              x2={width}
              y1={y(comparisonAverage)}
              y2={y(comparisonAverage)}
              className={styles.averageLine}
            />
            {active == null && (
              <text
                x={width}
                y={y(comparisonAverage) - 10}
                textAnchor="end"
                className={styles.averageLabel}
              >
                {comparisonLabel === "Prior period"
                  ? "Prior period avg"
                  : "Last year avg"}
              </text>
            )}
          </>
        )}
        {hasComparison && (!isOverview || activeIndex != null) && (
          <path
            d={path(points, "comparison", x, y)}
            className={styles.comparisonLine}
            opacity={isOverview ? 0.7 : undefined}
            strokeDasharray={isOverview ? undefined : "5 5"}
            strokeWidth={isOverview ? undefined : 2}
          />
        )}
        <path
          d={path(points, "value", x, y)}
          className={styles.currentLine}
          pathLength={1}
          strokeWidth={isOverview ? undefined : 2.5}
          style={isOverview ? { stroke: overviewColor } : undefined}
        />
        {points.length === 1 &&
          points[0].value != null &&
          Number.isFinite(points[0].value) && (
            <circle
              cx={x(0)}
              cy={y(points[0].value)}
              r={isOverview ? 5 : 4}
              className={styles.currentDot}
              style={isOverview ? { fill: overviewColor } : undefined}
            />
          )}
        {points.length === 1 &&
          points[0].comparison != null &&
          Number.isFinite(points[0].comparison) &&
          (!isOverview || activeIndex != null) && (
            <circle
              cx={x(0)}
              cy={y(points[0].comparison)}
              r="4"
              className={styles.comparisonDot}
            />
          )}
        {selected && activeIndex != null && (
          <g>
            <line
              x1={x(activeIndex)}
              x2={x(activeIndex)}
              y1={top}
              y2={height - bottom}
              className={styles.cursorLine}
              style={isOverview ? { strokeDasharray: "none" } : undefined}
            />
            {selected.value != null && Number.isFinite(selected.value) && (
              <circle
                cx={x(activeIndex)}
                cy={y(selected.value)}
                r={isOverview ? 5 : 4}
                className={styles.currentDot}
                style={isOverview ? { fill: overviewColor } : undefined}
              />
            )}
            {selected.comparison != null &&
              Number.isFinite(selected.comparison) &&
              !isOverview && (
                <circle
                  cx={x(activeIndex)}
                  cy={y(selected.comparison)}
                  r="3"
                  className={styles.comparisonDot}
                />
              )}
          </g>
        )}
        {!isOverview && (
          <>
            {dateTicks.map((index) => (
              <text
                key={index}
                x={x(index)}
                y={height - 7}
                textAnchor={
                  points.length === 1
                    ? "middle"
                    : index === 0
                      ? "start"
                      : index === points.length - 1
                        ? "end"
                        : "middle"
                }
                className={styles.axisText}
              >
                {tickDate(points[index].date)}
              </text>
            ))}
            {itemTicks.map((value) => (
              <text
                key={value}
                x={left - 10}
                y={y(value) + 4}
                textAnchor="end"
                className={styles.axisText}
              >
                {tickLabel(value)}
              </text>
            ))}
          </>
        )}
      </svg>
      {(!isOverview || selected) && (
        <div
          className={isOverview ? styles.overviewReadout : styles.readout}
          aria-live="polite"
          style={
            isOverview && activeIndex != null
              ? {
                  left: Math.max(70, Math.min(width - 70, x(activeIndex))),
                  transform: "translateX(-50%)",
                  whiteSpace: "nowrap",
                }
              : undefined
          }
        >
          {selected ? (
            <>
              <strong>{formatDate(selected.date)}</strong>
              {!isOverview && <> · {fmt(selected.value)}</>}
              {!isOverview && hasComparison && (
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
      )}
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
  const isScrollable = items.length > 24;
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
    <div
      className={`${styles.itemBars} ${isScrollable ? styles.scrollItemBars : ""}`}
      role={isScrollable ? "region" : "group"}
      aria-label="All items comparison chart"
      tabIndex={isScrollable ? 0 : undefined}
    >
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
        <span>Item</span>
        <span>{metric === "quantity" ? "Quantity" : "Net sales"}</span>
        <span>Current{showComparison ? " / last year" : ""}</span>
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
