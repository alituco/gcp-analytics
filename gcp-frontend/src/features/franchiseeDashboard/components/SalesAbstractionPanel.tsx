import React, { useState } from "react";
import dynamic from "next/dynamic";
import { Card, Nav } from "react-bootstrap";
import type { AOVBucket, SKUPerformance, BasketItem } from "../types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface Props {
  aovBuckets: AOVBucket[];
  topSKUs: SKUPerformance[];
  basketItems: BasketItem[];
}

type Tab = "aov" | "skus" | "basket";

const SalesAbstractionPanel: React.FC<Props> = ({
  aovBuckets,
  topSKUs,
  basketItems,
}) => {
  const [activeTab, setActiveTab] = useState<Tab>("skus");

  const aovChartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "bar",
      background: "transparent",
      toolbar: { show: false },
      sparkline: { enabled: false },
    },
    plotOptions: { bar: { borderRadius: 4, columnWidth: "60%" } },
    colors: ["#6366f1"],
    xaxis: {
      categories: aovBuckets.map((b) => b.bucket),
      labels: { style: { colors: "#6e829f", fontSize: "11px" } },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: { labels: { style: { colors: "#6e829f", fontSize: "10px" } } },
    grid: { borderColor: "rgba(255,255,255,0.04)", strokeDashArray: 4 },
    tooltip: { theme: "dark", y: { formatter: (v: number) => `${v} orders` } },
    dataLabels: { enabled: false },
  };

  const basketChartOptions: ApexCharts.ApexOptions = {
    chart: { type: "bar", background: "transparent", toolbar: { show: false } },
    plotOptions: {
      bar: { horizontal: true, borderRadius: 4, barHeight: "55%" },
    },
    colors: basketItems.map((b) => b.color),
    xaxis: {
      labels: {
        style: { colors: "#6e829f", fontSize: "10px" },
        formatter: (v) => `${v}%`,
      },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: {
      labels: { style: { colors: "#cdd5e0", fontSize: "11px" } },
    },
    grid: { borderColor: "rgba(255,255,255,0.04)", strokeDashArray: 4 },
    tooltip: {
      theme: "dark",
      y: { formatter: (v: number) => `${v.toFixed(1)}%` },
    },
    dataLabels: { enabled: false },
    legend: { show: false },
  };

  const trendIcon = (trend: SKUPerformance["trend"]) => {
    if (trend === "up")
      return <i className="ri-arrow-up-s-fill" style={{ color: "#10b981" }} />;
    if (trend === "down")
      return (
        <i className="ri-arrow-down-s-fill" style={{ color: "#ef4444" }} />
      );
    return <span style={{ color: "#6e829f" }}>—</span>;
  };

  return (
    <Card className="custom-card h-100">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-bar-chart-grouped-line me-2 text-info" />
          Sales Analytics
        </Card.Title>
        <Nav className="gap-1" style={{ fontSize: "0.75rem" }}>
          {(["skus", "aov", "basket"] as Tab[]).map((t) => (
            <Nav.Item key={t}>
              <button
                onClick={() => setActiveTab(t)}
                className="btn btn-sm px-2 py-1"
                style={{
                  fontSize: "0.72rem",
                  borderRadius: 6,
                  background:
                    activeTab === t ? "#6366f1" : "rgba(255,255,255,0.06)",
                  color: activeTab === t ? "#fff" : "#6e829f",
                  border: "none",
                }}
              >
                {t === "skus"
                  ? "Top SKUs"
                  : t === "aov"
                    ? "AOV Dist."
                    : "Basket"}
              </button>
            </Nav.Item>
          ))}
        </Nav>
      </Card.Header>
      <Card.Body className="p-3" style={{ overflowY: "auto" }}>
        {activeTab === "skus" && (
          <table
            className="table table-sm mb-0"
            style={{ fontSize: "0.75rem" }}
          >
            <thead>
              <tr
                style={{
                  color: "#6e829f",
                  borderColor: "rgba(255,255,255,0.06)",
                }}
              >
                <th className="fw-normal border-0 ps-0">#</th>
                <th className="fw-normal border-0">Item</th>
                <th className="fw-normal border-0 text-end">Revenue</th>
                <th className="fw-normal border-0 text-end">Units</th>
                <th className="fw-normal border-0 text-end">Attach</th>
                <th className="fw-normal border-0 text-end">Share</th>
                <th className="fw-normal border-0 text-center">Trend</th>
              </tr>
            </thead>
            <tbody>
              {topSKUs.map((sku) => (
                <tr
                  key={sku.rank}
                  style={{ borderColor: "rgba(255,255,255,0.04)" }}
                >
                  <td
                    className="ps-0 py-2 border-0"
                    style={{ color: "#6e829f" }}
                  >
                    {sku.rank}
                  </td>
                  <td className="py-2 border-0" style={{ color: "#cdd5e0" }}>
                    {sku.name}
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#cdd5e0" }}
                  >
                    ${sku.revenue.toLocaleString()}
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#6e829f" }}
                  >
                    {sku.units}
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#10b981" }}
                  >
                    {sku.attachRate.toFixed(1)}%
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#6e829f" }}
                  >
                    {sku.revenueShare.toFixed(1)}%
                  </td>
                  <td className="text-center py-2 border-0">
                    {trendIcon(sku.trend)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {activeTab === "aov" && (
          <SpkApexcharts
            chartOptions={aovChartOptions}
            chartSeries={[
              { name: "Orders", data: aovBuckets.map((b) => b.count) },
            ]}
            type="bar"
            height={280}
          />
        )}

        {activeTab === "basket" && (
          <SpkApexcharts
            chartOptions={basketChartOptions}
            chartSeries={[
              { name: "Share", data: basketItems.map((b) => b.percentage) },
            ]}
            type="bar"
            height={240}
          />
        )}
      </Card.Body>
    </Card>
  );
};

export default SalesAbstractionPanel;
