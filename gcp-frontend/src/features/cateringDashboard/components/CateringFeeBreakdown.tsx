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
  "Marketplace Fees Tax": "#6b7280",
};

const CateringFeeBreakdown: React.FC<Props> = ({ fees, scopeLabel }) => {
  if (!fees.length) {
    return (
      <Card
        className="custom-card"
        style={{ border: "1px solid rgba(255,255,255,0.06)" }}
      >
        <Card.Body
          className="p-3 text-center"
          style={{ fontSize: "0.8rem", color: "#6b7280" }}
        >
          No fee data available
        </Card.Body>
      </Card>
    );
  }

  const sorted = [...fees].sort((a, b) => b.total_amount - a.total_amount);
  const labels = sorted.map((f) => f.fee_type);
  const amounts = sorted.map((f) => parseFloat(f.total_amount.toFixed(2)));
  const colors = sorted.map((f) => FEE_COLORS[f.fee_type] ?? "#6b7280");
  const totalFees = amounts.reduce((s, v) => s + v, 0);
  const orderCount = sorted.reduce(
    (max, row) => Math.max(max, row.order_count),
    0,
  );
  const breakdownScope = scopeLabel ?? "this period";
  const breakdownSummary =
    orderCount > 0
      ? `${orderCount.toLocaleString("en-US")} orders · avg fee breakdown per order`
      : `No completed orders for ${breakdownScope} yet.`;

  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "bar",
      background: "transparent",
      toolbar: { show: false },
      animations: { enabled: true, speed: 700, easing: "easeinout" },
    },
    plotOptions: {
      bar: {
        borderRadius: 5,
        borderRadiusApplication: "end",
        horizontal: true,
        barHeight: "62%",
        distributed: true,
      },
    },
    colors,
    xaxis: {
      categories: labels,
      labels: {
        style: { colors: "#6b7280", fontSize: "10px" },
        formatter: (v: string) => {
          const n = Number(v);
          return n >= 1000 ? `$${(n / 1000).toFixed(0)}K` : `$${n.toFixed(0)}`;
        },
      },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: {
      labels: {
        style: { colors: "#e8eaf0", fontSize: "11px" },
        maxWidth: 160,
      },
    },
    grid: {
      borderColor: "rgba(255,255,255,0.04)",
      strokeDashArray: 4,
      xaxis: { lines: { show: true } },
      yaxis: { lines: { show: false } },
      padding: { left: 0, right: 16 },
    },
    tooltip: {
      theme: "dark",
      custom: ({
        dataPointIndex,
      }: {
        seriesIndex: number;
        dataPointIndex: number;
        w: unknown;
      }) => {
        const fee = sorted[dataPointIndex];
        if (!fee) return "";
        return `
          <div style="background:#16161c;border:1px solid rgba(255,255,255,0.08);padding:10px 14px;border-radius:8px;font-size:12px;box-shadow:0 4px 20px rgba(0,0,0,0.5)">
            <div style="color:#e8eaf0;font-weight:600;margin-bottom:6px">${fee.fee_type}</div>
            <div style="color:#6b7280">Total: <span style="color:#e8eaf0">$${fee.total_amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span></div>
            <div style="color:#6b7280">% of food rev: <span style="color:#fbbf24">${fee.pct_of_food.toFixed(2)}%</span></div>
            <div style="color:#6b7280">Avg/order: <span style="color:#e8eaf0">$${fee.avg_per_order.toFixed(2)}</span></div>
          </div>
        `;
      },
    },
    legend: { show: false },
    dataLabels: {
      enabled: true,
      style: {
        colors: ["rgba(255,255,255,0.7)"],
        fontSize: "10px",
        fontWeight: "500",
      },
      formatter: (v: number) => `${((v / totalFees) * 100).toFixed(1)}%`,
      offsetX: -4,
    },
    states: {
      hover: { filter: { type: "lighten", value: 0.08 } },
    },
  };

  const totalPctOfFood = sorted.reduce((s, f) => s + f.pct_of_food, 0);
  const avgPerOrder =
    orderCount > 0 ? sorted.reduce((s, f) => s + f.avg_per_order, 0) : 0;

  return (
    <Card
      className="custom-card d-flex flex-column"
      style={{
        border: "1px solid rgba(255,255,255,0.06)",
        overflow: "hidden",
        height: "100%",
      }}
    >
      <Card.Header>
        <Card.Title
          as="h6"
          className="mb-0 fw-semibold"
          style={{ color: "#e8eaf0" }}
        >
          <i className="ri-pie-chart-2-line me-2 text-danger" />
          Breakdown of EzCater Fees
        </Card.Title>
        <div style={{ fontSize: "0.71rem", color: "#6b7280", marginTop: 3 }}>
          {breakdownSummary}
        </div>
      </Card.Header>
      <Card.Body className="p-3 d-flex flex-column" style={{ flex: 1 }}>
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={[{ name: "Fee Amount ($)", data: amounts }]}
          type="bar"
          height={210}
        />

        {/* ── Fee summary stats ─────────────────────────────────────────── */}
        <div
          style={{
            marginTop: "auto",
            paddingTop: 12,
            borderTop: "1px solid rgba(255,255,255,0.05)",
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            gap: 8,
          }}
        >
          <div
            style={{
              background: "rgba(239,68,68,0.06)",
              border: "1px solid rgba(239,68,68,0.12)",
              borderRadius: 7,
              padding: "8px 10px",
              textAlign: "center",
            }}
          >
            <div
              style={{
                fontSize: "0.58rem",
                color: "#6b7280",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                marginBottom: 4,
              }}
            >
              Total Fees
            </div>
            <div
              style={{ fontSize: "1rem", fontWeight: 700, color: "#f87171" }}
            >
              {totalFees >= 1000
                ? `$${(totalFees / 1000).toFixed(1)}K`
                : `$${totalFees.toFixed(0)}`}
            </div>
          </div>
          <div
            style={{
              background: "rgba(251,191,36,0.06)",
              border: "1px solid rgba(251,191,36,0.12)",
              borderRadius: 7,
              padding: "8px 10px",
              textAlign: "center",
            }}
          >
            <div
              style={{
                fontSize: "0.58rem",
                color: "#6b7280",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                marginBottom: 4,
              }}
            >
              % of Food Rev
            </div>
            <div
              style={{ fontSize: "1rem", fontWeight: 700, color: "#fbbf24" }}
            >
              {totalPctOfFood.toFixed(1)}%
            </div>
          </div>
          <div
            style={{
              background: "rgba(139,92,246,0.06)",
              border: "1px solid rgba(139,92,246,0.12)",
              borderRadius: 7,
              padding: "8px 10px",
              textAlign: "center",
            }}
          >
            <div
              style={{
                fontSize: "0.58rem",
                color: "#6b7280",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                marginBottom: 4,
              }}
            >
              Avg / Order
            </div>
            <div
              style={{ fontSize: "1rem", fontWeight: 700, color: "#a78bfa" }}
            >
              ${avgPerOrder.toFixed(2)}
            </div>
          </div>
        </div>
      </Card.Body>
    </Card>
  );
};

export default CateringFeeBreakdown;
