/**
 * CateringFeeBreakdown
 *
 * Horizontal bar chart showing EzCater fee composition:
 * commission, delivery, payment txn fee, misc fees, rewards, marketplace tax.
 *
 * Uses ApexCharts (already in the project).
 */
import React from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";
import type { BackendFeeRow } from "../api/cateringApi";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface Props {
  fees: BackendFeeRow[];
  scopeLabel?: string;
}

const FEE_COLORS: Record<string, string> = {
  Commission: "#ef4444",
  "Delivery Fee": "#f59e0b",
  "Payment Transaction Fee": "#8b5cf6",
  "External Integration Fee": "#6366f1",
  "Misc Fees": "#ec4899",
  Rewards: "#10b981",
  "Marketplace Fees Tax": "#6e829f",
};

const CateringFeeBreakdown: React.FC<Props> = ({ fees, scopeLabel }) => {
  if (!fees.length) {
    return (
      <Card className="custom-card">
        <Card.Body
          className="p-3 text-center text-muted"
          style={{ fontSize: "0.8rem" }}
        >
          No fee data available
        </Card.Body>
      </Card>
    );
  }

  const sorted = [...fees].sort((a, b) => b.total_amount - a.total_amount);
  const labels = sorted.map((f) => f.fee_type);
  const amounts = sorted.map((f) => parseFloat(f.total_amount.toFixed(2)));
  const colors = sorted.map((f) => FEE_COLORS[f.fee_type] ?? "#6e829f");
  const totalFees = amounts.reduce((s, v) => s + v, 0);
  const orderCount = sorted.reduce(
    (max, row) => Math.max(max, row.order_count),
    0,
  );
  const orderWord = orderCount === 1 ? "order" : "orders";
  const breakdownScope = scopeLabel ?? "this scope";
  const breakdownSummary =
    orderCount > 0
      ? `Over ${orderCount.toLocaleString("en-US")} ${orderWord} for ${breakdownScope}, this is the average breakdown.`
      : `No completed orders for ${breakdownScope} yet.`;

  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "bar",
      background: "transparent",
      toolbar: { show: false },
      animations: { enabled: true, speed: 600 },
    },
    plotOptions: {
      bar: {
        borderRadius: 4,
        horizontal: true,
        barHeight: "55%",
        distributed: true,
      },
    },
    colors,
    xaxis: {
      categories: labels,
      labels: {
        style: { colors: "#6e829f", fontSize: "11px" },
        formatter: (v: string) => {
          const n = Number(v);
          return n >= 1000 ? `$${(n / 1000).toFixed(0)}K` : `$${n.toFixed(0)}`;
        },
      },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: {
      labels: { style: { colors: "#cdd5e0", fontSize: "11px" } },
    },
    grid: {
      borderColor: "rgba(255,255,255,0.04)",
      strokeDashArray: 4,
      xaxis: { lines: { show: true } },
      yaxis: { lines: { show: false } },
    },
    tooltip: {
      theme: "dark",
      y: {
        formatter: (v: number) =>
          `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      },
      custom: ({
        seriesIndex,
        dataPointIndex,
        w,
      }: {
        seriesIndex: number;
        dataPointIndex: number;
        w: {
          globals: { initialSeries: { data: number[] }[] };
          config: { xaxis: { categories: string[] } };
        };
      }) => {
        const fee = sorted[dataPointIndex];
        if (!fee) return "";
        return `
          <div style="background:#1e1e22;border:1px solid rgba(255,255,255,0.1);padding:10px 14px;border-radius:8px;font-size:12px">
            <div style="color:#cdd5e0;font-weight:600;margin-bottom:4px">${fee.fee_type}</div>
            <div style="color:#6e829f">Total: <span style="color:#cdd5e0">$${fee.total_amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span></div>
            <div style="color:#6e829f">% of food: <span style="color:#f59e0b">${fee.pct_of_food.toFixed(2)}%</span></div>
            <div style="color:#6e829f">Avg/order: <span style="color:#cdd5e0">$${fee.avg_per_order.toFixed(2)}</span></div>
          </div>
        `;
      },
    },
    legend: { show: false },
    dataLabels: {
      enabled: true,
      style: { colors: ["#cdd5e0"], fontSize: "10px" },
      formatter: (v: number) => `${((v / totalFees) * 100).toFixed(1)}%`,
    },
  };

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-pie-chart-2-line me-2 text-danger" />
          EzCater Fee Composition
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
          {breakdownSummary}
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={[{ name: "Fee Amount", data: amounts }]}
          type="bar"
          height={220}
        />
      </Card.Body>
    </Card>
  );
};

export default CateringFeeBreakdown;
