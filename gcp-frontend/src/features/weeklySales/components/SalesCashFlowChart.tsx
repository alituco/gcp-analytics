/**
 * SalesCashFlowChart
 *
 * Stacked-bar chart visualising how Gross Sales flows down to Net Revenue
 * each week:
 *   Gross Sales = Net Revenue (green) + Tax (amber) + Discounts (red)
 *
 * Each bar totals to gross_sales. The chart makes it immediately clear how
 * much revenue is absorbed by discounts and taxes week-over-week.
 */
import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card, Badge } from "react-bootstrap";
import type { WeeklyStoreDataPoint } from "../types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface Props {
  weeklyData: WeeklyStoreDataPoint[];
  title?: string;
}

function fmt(v: number): string {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

const SalesCashFlowChart: React.FC<Props> = ({
  weeklyData,
  title = "Weekly Sales Cash Flow",
}) => {
  const categories = useMemo(
    () => weeklyData.map((d) => d.weekLabel),
    [weeklyData],
  );

  // Derive each component per week
  const netRevenue = useMemo(
    () =>
      weeklyData.map((d) => {
        const nr = d.sales - (d.tax ?? 0);
        return Math.max(0, Math.round(nr * 100) / 100);
      }),
    [weeklyData],
  );

  const taxData = useMemo(
    () =>
      weeklyData.map((d) => Math.max(0, Math.round((d.tax ?? 0) * 100) / 100)),
    [weeklyData],
  );

  const discounts = useMemo(
    () =>
      weeklyData.map((d) => {
        const disc = (d.grossSales ?? d.sales) - d.sales;
        return Math.max(0, Math.round(disc * 100) / 100);
      }),
    [weeklyData],
  );

  // Summary totals for the legend pills
  const totals = useMemo(() => {
    const gross = weeklyData.reduce((s, d) => s + (d.grossSales ?? d.sales), 0);
    const disc = weeklyData.reduce(
      (s, d) => s + Math.max(0, (d.grossSales ?? d.sales) - d.sales),
      0,
    );
    const tax = weeklyData.reduce((s, d) => s + (d.tax ?? 0), 0);
    const net = weeklyData.reduce(
      (s, d) => s + Math.max(0, d.sales - (d.tax ?? 0)),
      0,
    );
    return { gross, disc, tax, net };
  }, [weeklyData]);

  const chartOptions: ApexCharts.ApexOptions = useMemo(
    () => ({
      chart: {
        type: "bar",
        stacked: true,
        background: "transparent",
        toolbar: { show: false },
        fontFamily: "Inter, sans-serif",
        animations: { enabled: true, speed: 600 },
      },
      plotOptions: {
        bar: {
          borderRadius: 3,
          columnWidth: "65%",
        },
      },
      colors: ["#10b981", "#f59e0b", "#ef4444"],
      xaxis: {
        categories,
        labels: {
          style: { colors: "#6e829f", fontSize: "11px" },
          rotate: -30,
          hideOverlappingLabels: true,
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        labels: {
          style: { colors: "#6e829f" },
          formatter: (v: number) =>
            v >= 1000 ? `$${(v / 1000).toFixed(0)}K` : `$${v.toFixed(0)}`,
        },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.06)",
        strokeDashArray: 4,
      },
      legend: { show: false },
      dataLabels: { enabled: false },
      tooltip: {
        theme: "dark",
        shared: true,
        intersect: false,
        y: {
          formatter: (v: number) => fmt(v),
        },
      },
    }),
    [categories],
  );

  const series = useMemo(
    () => [
      { name: "Net Revenue", data: netRevenue },
      { name: "Tax", data: taxData },
      { name: "Discounts", data: discounts },
    ],
    [netRevenue, taxData, discounts],
  );

  if (!weeklyData.length) return null;

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-flow-chart me-2 text-primary" />
          {title}
        </Card.Title>
        <div className="d-flex flex-wrap gap-2 align-items-center">
          <Badge
            style={{
              background: "rgba(16,185,129,0.15)",
              color: "#10b981",
              fontSize: "0.7rem",
            }}
          >
            Net Revenue {fmt(totals.net)}
          </Badge>
          <Badge
            style={{
              background: "rgba(245,158,11,0.15)",
              color: "#f59e0b",
              fontSize: "0.7rem",
            }}
          >
            Tax {fmt(totals.tax)}
          </Badge>
          <Badge
            style={{
              background: "rgba(239,68,68,0.15)",
              color: "#ef4444",
              fontSize: "0.7rem",
            }}
          >
            Discounts {fmt(totals.disc)}
          </Badge>
          <span style={{ fontSize: "0.72rem", color: "#6e829f" }}>
            Gross {fmt(totals.gross)}
          </span>
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={series}
          type="bar"
          height={280}
          width="100%"
        />
      </Card.Body>
    </Card>
  );
};

export default SalesCashFlowChart;
