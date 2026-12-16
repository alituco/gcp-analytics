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
import { Card } from "react-bootstrap";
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

function fmt(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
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

  const missingTax = weeklyData.some((d) => d.tax === null);
  // Keep a gap for every component of a week with no tax breakdown.
  // Partial stacks would make gross sales appear lower than reported.
  const netRevenue = useMemo(
    () =>
      weeklyData.map((d) => {
        if (d.tax === null) return null;
        const nr = d.sales - (d.tax ?? 0);
        return Math.max(0, Math.round(nr * 100) / 100);
      }),
    [weeklyData],
  );

  const taxData = useMemo(
    () =>
      weeklyData.map((d) =>
        d.tax === null
          ? null
          : Math.max(0, Math.round((d.tax ?? 0) * 100) / 100),
      ),
    [weeklyData],
  );

  const discounts = useMemo(
    () =>
      weeklyData.map((d) => {
        if (d.tax === null) return null;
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
    if (missingTax) return { gross, disc, tax: null, net: null };
    const tax = weeklyData.reduce((s, d) => s + (d.tax ?? 0), 0);
    const net = weeklyData.reduce(
      (s, d) => s + Math.max(0, d.sales - (d.tax ?? 0)),
      0,
    );
    return { gross, disc, tax, net };
  }, [weeklyData, missingTax]);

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

  const summaryChips = [
    { label: "Net Revenue", value: totals.net, color: "#10b981" },
    { label: "Tax", value: totals.tax, color: "#f59e0b" },
    { label: "Discounts", value: totals.disc, color: "#ef4444" },
  ];

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-flow-chart me-2 text-primary" />
          {title}
        </Card.Title>
        <div className="cash-flow-summary" aria-label="Cash flow totals">
          {summaryChips.map((chip) => (
            <span className="cash-flow-summary__chip" key={chip.label}>
              <span
                className="cash-flow-summary__dot"
                style={{ backgroundColor: chip.color }}
                aria-hidden="true"
              />
              <span className="cash-flow-summary__label">{chip.label}</span>
              <span className="cash-flow-summary__value">
                {fmt(chip.value)}
              </span>
            </span>
          ))}
          <span className="cash-flow-summary__gross">
            <span>Gross</span>
            <strong>{fmt(totals.gross)}</strong>
          </span>
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        {missingTax && (
          <p className="text-muted fs-12">
            Weeks with missing tax data have no bar. Tax and net revenue totals
            are unavailable for this period.
          </p>
        )}
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={series}
          type="bar"
          height={280}
          width="100%"
        />
      </Card.Body>

      <style jsx>{`
        .cash-flow-summary {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 0.45rem;
          justify-content: flex-end;
        }

        .cash-flow-summary__chip {
          align-items: center;
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(140, 162, 189, 0.16);
          border-radius: 999px;
          color: #d8e2ef;
          display: inline-flex;
          gap: 0.38rem;
          min-height: 26px;
          padding: 0.24rem 0.56rem;
          white-space: nowrap;
        }

        .cash-flow-summary__dot {
          border-radius: 999px;
          flex: 0 0 7px;
          height: 7px;
          opacity: 0.9;
          width: 7px;
        }

        .cash-flow-summary__label {
          color: #8ca2bd;
          font-size: 0.69rem;
          font-weight: 600;
          letter-spacing: 0;
        }

        .cash-flow-summary__value {
          color: #eef4fb;
          font-size: 0.72rem;
          font-weight: 700;
        }

        .cash-flow-summary__gross {
          align-items: baseline;
          color: #6e829f;
          display: inline-flex;
          font-size: 0.72rem;
          gap: 0.32rem;
          padding-left: 0.15rem;
          white-space: nowrap;
        }

        .cash-flow-summary__gross strong {
          color: #d8e2ef;
          font-size: 0.74rem;
          font-weight: 700;
        }

        @media (max-width: 575.98px) {
          .cash-flow-summary {
            justify-content: flex-start;
            width: 100%;
          }
        }
      `}</style>
    </Card>
  );
};

export default SalesCashFlowChart;
