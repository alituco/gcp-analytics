import dynamic from "next/dynamic";
import type { ApexOptions } from "apexcharts";
import type { Overview } from "./types";
import {
  weeklyTooltip,
  splitCategories,
  chartAmounts,
  financialPercent,
  orderedCategories,
} from "./feeTooltip";
import { ChartSkeleton } from "./ChartSkeleton";
import styles from "./CateringOverview.module.css";
const Chart = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false, loading: () => <ChartSkeleton /> },
);
const money = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    n,
  );
const label = (date: string) =>
  new Date(date + "T00:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
export function CashSplit({ weeks = [] }: { weeks: Overview["weeks"] }) {
  const categories = orderedCategories(weeks);
  const colors = categories.map((c) => c.color);
  const series = categories.map((category) => ({
    name: category.label,
    data: weeks.map((w) => {
      if (!w.orders) return null;
      const index = splitCategories.indexOf(category);
      return chartAmounts(w)[index];
    }),
  }));
  const options: ApexOptions = {
    chart: {
      type: "bar",
      stacked: true,
      background: "transparent",
      toolbar: { show: false },
      fontFamily: "inherit",
    },
    colors,
    plotOptions: { bar: { columnWidth: "62%", borderRadius: 3 } },
    dataLabels: {
      enabled: true,
      formatter: (value, { dataPointIndex }) => {
        const percent = financialPercent(Number(value), weeks[dataPointIndex]);
        return Math.abs(parseFloat(percent)) >= 5 ? percent : "";
      },
      style: { fontSize: "11px", fontWeight: 600, colors: ["#fff"] },
      background: { enabled: false },
      dropShadow: { enabled: false },
    },
    legend: { show: false },
    xaxis: {
      categories: weeks.map((w) => label(w.week) + (w.partial ? "*" : "")),
      axisBorder: { show: false },
      axisTicks: { show: false },
      labels: { style: { colors: "#8797ab", fontSize: "11px" } },
    },
    yaxis: {
      labels: {
        style: { colors: "#8797ab" },
        formatter: (v) =>
          Math.abs(v) >= 1000
            ? "$" + (v / 1000).toFixed(0) + "K"
            : "$" + v.toFixed(0),
      },
    },
    grid: { borderColor: "rgba(140,162,189,.13)", strokeDashArray: 4 },
    tooltip: {
      theme: "dark",
      shared: true,
      intersect: false,
      custom: ({ dataPointIndex }: { dataPointIndex: number }) => {
        const week = weeks[dataPointIndex];
        if (!week) return "";
        return `<div style="padding:14px;min-width:270px;background:#17212b;color:#e6edf5;font-size:12px"><div style="margin-bottom:8px;color:#a5b4c5">${label(week.week)} – ${label(week.through)}</div>${weeklyTooltip(week)}</div>`;
      },
      y: { formatter: money },
      x: {
        formatter: (_v, { dataPointIndex }) => {
          const w = weeks[dataPointIndex];
          return w
            ? label(w.week) +
                " – " +
                label(w.through) +
                (w.partial ? " (partial)" : "")
            : "";
        },
      },
    },
    noData: { text: "No imported orders for this period" },
  };
  return (
    <section
      className={styles.weeklyChart}
      aria-label="Weekly Financials breakdown"
    >
      <div className={styles.chartHeading}>
        <h2>Weekly Financials breakdown</h2>
        <div className={styles.chartSummary}>
          <span>
            Caterer Total Due{" "}
            <strong>
              {money(weeks.reduce((sum, week) => sum + week.netEarnings, 0))}
            </strong>
          </span>
        </div>
      </div>
      <div className={styles.chartLegend} aria-label="Chart color legend">
        {series.map((s, i) => (
          <span key={s.name}>
            <i style={{ background: colors[i] }} />
            {s.name}
          </span>
        ))}
      </div>
      <Chart
        chartOptions={options}
        chartSeries={series}
        type="bar"
        height={300}
        width="100%"
      />
    </section>
  );
}
