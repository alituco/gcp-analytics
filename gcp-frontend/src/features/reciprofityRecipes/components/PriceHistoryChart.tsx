import dynamic from "next/dynamic";
import React, { useEffect, useMemo, useState } from "react";

import RecipeSkeleton from "@/src/features/recipeCatalog/RecipeSkeleton";

import type { ReciprofityMoney } from "../api/types";
import styles from "./ReciprofityRecipeViewer.module.css";
import {
  filterPriceHistoryByRange,
  historyDateTimestamp,
  PRICE_HISTORY_RANGES,
  type PriceHistoryRange,
} from "./priceHistoryRange";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  {
    ssr: false,
    loading: () => (
      <RecipeSkeleton variant="chart" label="Loading price history chart" />
    ),
  },
);

const comparisonColors = [
  "#22c55e",
  "#60a5fa",
  "#fbbf24",
  "#c084fc",
  "#2dd4bf",
  "#fb7185",
  "#a3e635",
  "#fb923c",
  "#818cf8",
  "#f472b6",
];

export type PriceHistoryChartPoint = {
  id: string;
  date: string | null;
  value: ReciprofityMoney;
  description?: string | null;
  sourceOrdinal?: number;
  seriesKey?: string;
  seriesLabel?: string;
};

export type PriceHistoryMetric = {
  key: string;
  label: string;
  unit?: string | null;
  note?: string | null;
  compare?: boolean;
  preserveGaps?: boolean;
  points: PriceHistoryChartPoint[];
};

function numericValue(value: ReciprofityMoney): number | null {
  if (value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDate(date: string | null): string {
  if (!date) return "Date unavailable";
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function formatAmount(value: number, unit?: string | null): string {
  const precision = Math.abs(value) < 1 && value !== 0 ? 4 : 2;
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: precision,
  }).format(value);
  return unit ? `${amount} / ${unit}` : amount;
}

export function PriceHistoryChart({
  title = "Pricing history",
  subtitle,
  metrics,
  dateLabel = "Effective date",
  metricLabel = "Price",
  controls,
  emptyMessage = "No recorded price values are available for this item.",
}: {
  title?: string;
  subtitle?: string | null;
  metrics: PriceHistoryMetric[];
  dateLabel?: string;
  metricLabel?: string;
  controls?: React.ReactNode;
  emptyMessage?: string;
}) {
  const availableMetrics = useMemo(
    () =>
      metrics.filter((metric) =>
        metric.points.some((point) => numericValue(point.value) !== null),
      ),
    [metrics],
  );
  const [selectedKey, setSelectedKey] = useState(
    () => availableMetrics[0]?.key ?? "",
  );
  const [timeRange, setTimeRange] = useState<PriceHistoryRange>("ALL");
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);
  useEffect(() => setHiddenSeries([]), [selectedKey]);

  useEffect(() => {
    if (!availableMetrics.some((metric) => metric.key === selectedKey)) {
      setSelectedKey(availableMetrics[0]?.key ?? "");
    }
  }, [availableMetrics, selectedKey]);

  const selectedMetric =
    availableMetrics.find((metric) => metric.key === selectedKey) ??
    availableMetrics[0];

  const preparedPoints = useMemo(() => {
    if (!selectedMetric) return [];
    return selectedMetric.points
      .map((point) => ({ ...point, numeric: numericValue(point.value) }))
      .filter(
        (
          point,
        ): point is PriceHistoryChartPoint & {
          numeric: number | null;
        } => point.numeric !== null || selectedMetric.preserveGaps === true,
      )
      .sort((left, right) => {
        if (!left.date && !right.date) {
          return (right.sourceOrdinal ?? 0) - (left.sourceOrdinal ?? 0);
        }
        if (!left.date) return 1;
        if (!right.date) return -1;
        return (
          left.date.localeCompare(right.date) ||
          (right.sourceOrdinal ?? 0) - (left.sourceOrdinal ?? 0)
        );
      });
  }, [selectedMetric]);

  const allDatedPoints = preparedPoints.filter((point) => point.date);
  const datedPoints = useMemo(
    () => filterPriceHistoryByRange(allDatedPoints, timeRange),
    [allDatedPoints, timeRange],
  );
  const undatedCount = preparedPoints.length - allDatedPoints.length;
  const pricedPoints = datedPoints.filter((point) => point.numeric !== null);
  const latestPoint = allDatedPoints.findLast(
    (point) => point.numeric !== null,
  );

  const chartOptions: ApexCharts.ApexOptions = useMemo(
    () => ({
      chart: {
        type: "line",
        background: "transparent",
        toolbar: { show: false },
        zoom: { enabled: false },
        animations: { enabled: !selectedMetric?.compare, speed: 350 },
        fontFamily: "inherit",
      },
      colors: selectedMetric?.compare ? comparisonColors : ["#22c55e"],
      legend: {
        show: false,
        position: "bottom",
        labels: { colors: "#7c8da5" },
      },
      dataLabels: { enabled: false },
      stroke: { curve: "straight", width: 2.25 },
      markers: {
        size:
          pricedPoints.length < datedPoints.length || datedPoints.length === 1
            ? 4
            : 2,
        strokeWidth: 0,
        hover: { size: 5 },
      },
      grid: {
        borderColor: "rgba(148, 163, 184, 0.12)",
        strokeDashArray: 4,
        padding: { left: 4, right: 8, top: 0, bottom: 0 },
      },
      xaxis: {
        type: "datetime",
        labels: {
          datetimeUTC: true,
          style: { colors: "#7c8da5", fontSize: "10px" },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
        tooltip: { enabled: false },
      },
      yaxis: {
        forceNiceScale: true,
        labels: {
          style: { colors: "#7c8da5", fontSize: "10px" },
          formatter: (value: number) => formatAmount(value),
        },
      },
      tooltip: {
        theme: "dark",
        shared: false,
        x: { format: "MMM d, yyyy" },
        y: {
          formatter: (value: number) =>
            formatAmount(value, selectedMetric?.unit),
          title: {
            formatter: (name: string) =>
              `${selectedMetric?.compare ? name : (selectedMetric?.label ?? "Price")}: `,
          },
        },
      },
      noData: { text: "No dated history", style: { color: "#7c8da5" } },
    }),
    [
      datedPoints.length,
      pricedPoints.length,
      selectedMetric?.label,
      selectedMetric?.unit,
      selectedMetric?.compare,
    ],
  );

  const chartSeries = useMemo(
    () =>
      selectedMetric?.compare
        ? [...new Set(selectedMetric.points.map((p) => p.seriesKey))].map(
            (key) => ({
              name:
                selectedMetric.points.find((p) => p.seriesKey === key)
                  ?.seriesLabel ?? "Supplier",
              data: datedPoints
                .filter((p) => p.seriesKey === key)
                .map((p) => ({
                  x: historyDateTimestamp(p.date as string),
                  y: p.numeric,
                })),
            }),
          )
        : [
            {
              name: selectedMetric?.label ?? "Price",
              data: datedPoints.map((point) => ({
                x: historyDateTimestamp(point.date as string),
                y: point.numeric,
              })),
            },
          ],
    [datedPoints, selectedMetric],
  );

  return (
    <section
      className={styles.historyCard}
      aria-labelledby="price-history-title"
    >
      <div className={styles.historyHeader}>
        <div>
          <h2 id="price-history-title">{title}</h2>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {latestPoint &&
        latestPoint.numeric !== null &&
        selectedMetric &&
        !selectedMetric.compare ? (
          <div className={styles.latestPrice}>
            <span>Latest recorded</span>
            <strong>
              {formatAmount(latestPoint.numeric, selectedMetric.unit)}
            </strong>
          </div>
        ) : null}
      </div>

      {selectedMetric || controls ? (
        <div className={styles.historyControls}>
          {controls}
          {availableMetrics.length > 1 ? (
            <label className={styles.metricSelect}>
              <span>{metricLabel}</span>
              <select
                value={selectedMetric?.key}
                onChange={(event) => setSelectedKey(event.target.value)}
              >
                {availableMetrics.map((metric) => (
                  <option value={metric.key} key={metric.key}>
                    {metric.label}
                    {metric.unit ? ` / ${metric.unit}` : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {allDatedPoints.length > 0 ? (
            <div
              className={styles.historyRangeGroup}
              role="group"
              aria-label="Pricing history time range"
              title="Ranges end on the latest recorded price date"
            >
              {PRICE_HISTORY_RANGES.map((range) => (
                <button
                  key={range.key}
                  type="button"
                  className={
                    timeRange === range.key ? styles.historyRangeActive : ""
                  }
                  aria-pressed={timeRange === range.key}
                  onClick={() => setTimeRange(range.key)}
                >
                  {range.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {selectedMetric?.note ? (
        <p className={styles.sourceNote}>{selectedMetric.note}</p>
      ) : null}

      {!selectedMetric ? (
        <div className={styles.chartEmpty}>
          <i className="ri-line-chart-line" aria-hidden="true" />
          <strong>No pricing history</strong>
          <span>{emptyMessage}</span>
        </div>
      ) : datedPoints.length === 0 ? (
        <div className={styles.chartEmpty}>
          <i className="ri-calendar-close-line" aria-hidden="true" />
          <strong>No dated pricing history</strong>
          <span>
            {preparedPoints.length.toLocaleString()} record
            {preparedPoints.length === 1 ? " has" : "s have"} no effective date.
          </span>
        </div>
      ) : pricedPoints.length === 0 ? (
        <div className={styles.chartEmpty}>
          <strong>
            No {selectedMetric.label.toLowerCase()} in this date range
          </strong>
        </div>
      ) : selectedMetric.preserveGaps && pricedPoints.length === 1 ? (
        <div className={styles.chartEmpty}>
          <strong>
            {formatDate(pricedPoints[0].date)} ·{" "}
            {formatAmount(pricedPoints[0].numeric!, selectedMetric.unit)}
          </strong>
          <span>Only one month has a value in this range.</span>
        </div>
      ) : (
        <div
          className={styles.chart}
          role="img"
          aria-label={`${selectedMetric.label} history for ${timeRange === "ALL" ? "all recorded time" : timeRange} with ${pricedPoints.length} dated price records`}
        >
          <SpkApexcharts
            chartOptions={chartOptions}
            chartSeries={
              selectedMetric.compare
                ? chartSeries.map((s) => ({
                    ...s,
                    data: hiddenSeries.includes(s.name) ? [] : s.data,
                  }))
                : chartSeries
            }
            type="line"
            height={selectedMetric.compare ? 280 : 230}
            width="100%"
          />
        </div>
      )}

      {selectedMetric?.compare && chartSeries.length > 0 ? (
        <div
          className={styles.comparisonLegend}
          role="group"
          aria-label="Show or hide supplier lines"
        >
          {chartSeries.map((series, index) => (
            <button
              type="button"
              key={series.name}
              aria-pressed={!hiddenSeries.includes(series.name)}
              onClick={() =>
                setHiddenSeries((hidden) =>
                  hidden.includes(series.name)
                    ? hidden.filter((name) => name !== series.name)
                    : [...hidden, series.name],
                )
              }
            >
              <span
                aria-hidden="true"
                style={{
                  backgroundColor:
                    comparisonColors[index % comparisonColors.length],
                }}
              />
              {series.name}
            </button>
          ))}
        </div>
      ) : null}

      {undatedCount > 0 ? (
        <p className={styles.historyNote}>
          {undatedCount.toLocaleString()} undated record
          {undatedCount === 1 ? " is" : "s are"} retained but not plotted.
        </p>
      ) : null}

      {preparedPoints.length > 0 && selectedMetric ? (
        <details className={styles.historyDetails}>
          <summary>
            View {preparedPoints.length.toLocaleString()} price record
            {preparedPoints.length === 1 ? "" : "s"}
          </summary>
          <div className={styles.historyTableScroll}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{dateLabel}</th>
                  {selectedMetric.compare ? (
                    <th scope="col">Supplier / SKU / distributor</th>
                  ) : null}
                  <th scope="col">{selectedMetric.label}</th>
                  <th scope="col">Description</th>
                </tr>
              </thead>
              <tbody>
                {preparedPoints.map((point) => (
                  <tr key={point.id}>
                    <td>{formatDate(point.date)}</td>
                    {selectedMetric.compare ? (
                      <td>{point.seriesLabel}</td>
                    ) : null}
                    <td>
                      {point.numeric === null
                        ? "Incomplete"
                        : formatAmount(point.numeric, selectedMetric.unit)}
                    </td>
                    <td>{point.description || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </section>
  );
}
