import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, Spinner, Table, Badge } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import { useOloDashboard, type OloPeriod } from "../hooks/useOloDashboard";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  {
    ssr: false,
    loading: () => <div style={{ height: 220, background: "#16161a" }} />,
  },
);

function fmt$(n: number) {
  return (
    "$" +
    n.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}
function fmtK(n: number) {
  return "$" + (n / 1000).toFixed(1) + "K";
}
function fmtPct(n: number) {
  return (n * 100).toFixed(1) + "%";
}

function KpiCard({
  label,
  value,
  sub,
  color,
  loading,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
  loading: boolean;
}) {
  return (
    <Card
      className="custom-card h-100"
      style={{ background: "#16161a", border: "1px solid #2a2a35" }}
    >
      <Card.Body className="py-3 px-3 text-center">
        <div
          style={{
            fontSize: "0.7rem",
            color: "#888",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            marginBottom: 6,
          }}
        >
          {label}
        </div>
        {loading ? (
          <Spinner size="sm" style={{ color: "#555" }} />
        ) : (
          <div
            style={{
              fontSize: "1.5rem",
              fontWeight: 700,
              color: color || "#fff",
            }}
          >
            {value}
          </div>
        )}
        {sub && (
          <div style={{ fontSize: "0.72rem", color: "#555", marginTop: 2 }}>
            {sub}
          </div>
        )}
      </Card.Body>
    </Card>
  );
}

const PERIOD_OPTIONS: { label: string; value: OloPeriod }[] = [
  { label: "7D", value: "7" },
  { label: "30D", value: "30" },
  { label: "90D", value: "90" },
  { label: "1Y", value: "365" },
];

const CHANNEL_COLORS: Record<string, string> = {
  "Rusty Taco": "#7c3aed",
  DoorDash: "#dc2626",
  Uber: "#000",
  Grubhub: "#f97316",
};
function channelColor(ch: string): string {
  return CHANNEL_COLORS[ch] || "#6b7280";
}

export default function OloDashboard() {
  const {
    kpis,
    dailyTrend,
    channelMix,
    stores,
    loading,
    error,
    period,
    setPeriod,
  } = useOloDashboard();

  // Daily trend chart options
  const trendOptions = useMemo(
    () => ({
      chart: {
        type: "line",
        background: "transparent",
        toolbar: { show: false },
        sparkline: { enabled: false },
      },
      stroke: { curve: "smooth", width: 2 },
      colors: ["#7c3aed", "#22c55e"],
      xaxis: {
        categories: dailyTrend.map((d) => d.date.slice(5)),
        labels: {
          show: dailyTrend.length <= 60,
          style: { colors: "#555", fontSize: "10px" },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        labels: {
          style: { colors: "#555" },
          formatter: (v: number) => fmtK(v),
        },
      },
      grid: { borderColor: "#1e1e2e" },
      legend: { labels: { colors: "#888" } },
      tooltip: { theme: "dark" },
    }),
    [dailyTrend],
  );

  const trendSeries = useMemo(
    () => [
      {
        name: "Revenue",
        data: dailyTrend.map((d) => Number(d.revenue.toFixed(2))),
      },
      { name: "Orders × $10", data: dailyTrend.map((d) => d.orders * 10) },
    ],
    [dailyTrend],
  );

  // Channel donut
  const channelOptions = useMemo(
    () => ({
      chart: { type: "donut", background: "transparent" },
      colors: channelMix.map((c) => channelColor(c.channel)),
      labels: channelMix.map((c) => c.channel),
      legend: { position: "bottom" as const, labels: { colors: "#888" } },
      dataLabels: { enabled: true, style: { colors: ["#fff"] } },
      tooltip: { theme: "dark" },
      plotOptions: { pie: { donut: { size: "65%" } } },
    }),
    [channelMix],
  );

  const channelSeries = channelMix.map((c) => c.orders);

  return (
    <div>
      <Seo title="OLO Order Analytics" />
      <div className="d-flex align-items-center justify-content-between mb-4 flex-wrap gap-2">
        <div>
          <h4 className="fw-bold mb-0" style={{ color: "#fff" }}>
            OLO Order Analytics
          </h4>
          <div style={{ fontSize: "0.75rem", color: "#666" }}>
            Jan 2025 – Apr 2026 · {stores.length} active stores · direct,
            DoorDash, Uber
          </div>
        </div>
        <div className="d-flex gap-1">
          {PERIOD_OPTIONS.map((p) => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              style={{
                padding: "5px 14px",
                fontSize: "0.78rem",
                borderRadius: 6,
                border: "none",
                cursor: "pointer",
                background: period === p.value ? "#7c3aed" : "#2a2a35",
                color: period === p.value ? "#fff" : "#888",
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          className="alert alert-danger mb-3"
          style={{ fontSize: "0.85rem" }}
        >
          {error}
        </div>
      )}

      {/* KPIs */}
      <Row className="g-3 mb-4">
        {[
          {
            label: "Total Orders",
            value: loading ? "…" : (kpis?.totalOrders.toLocaleString() ?? "—"),
            color: "#fff",
          },
          {
            label: "Total Revenue",
            value: loading ? "…" : fmtK(kpis?.totalRevenue ?? 0),
            color: "#22c55e",
          },
          {
            label: "Avg Order Value",
            value: loading ? "…" : fmt$(kpis?.avgOrderValue ?? 0),
            color: "#a78bfa",
          },
          {
            label: "Delivery %",
            value: loading ? "…" : fmtPct(kpis?.deliveryPct ?? 0),
            sub: "dispatch orders",
            color: "#60a5fa",
          },
          {
            label: "3rd Party %",
            value: loading ? "…" : fmtPct(kpis?.thirdPartyPct ?? 0),
            sub: "DoorDash / Uber etc",
            color: "#f59e0b",
          },
          {
            label: "Opt-In Rate",
            value: loading ? "…" : fmtPct(kpis?.optInPct ?? 0),
            sub: "marketing consent",
            color: "#ec4899",
          },
        ].map((k) => (
          <Col xs={6} sm={4} md={2} key={k.label}>
            <KpiCard {...k} loading={loading} />
          </Col>
        ))}
      </Row>

      {/* Charts row */}
      <Row className="g-3 mb-4">
        <Col xl={8}>
          <Card
            className="custom-card"
            style={{ background: "#16161a", border: "1px solid #2a2a35" }}
          >
            <Card.Header
              style={{
                background: "transparent",
                borderBottom: "1px solid #2a2a35",
              }}
            >
              <span className="fw-semibold" style={{ fontSize: "0.85rem" }}>
                Daily Revenue & Order Trend
              </span>
            </Card.Header>
            <Card.Body>
              {loading ? (
                <div
                  className="d-flex justify-content-center align-items-center"
                  style={{ height: 220 }}
                >
                  <Spinner style={{ color: "#555" }} />
                </div>
              ) : dailyTrend.length > 0 ? (
                <SpkApexcharts
                  type="line"
                  chartSeries={trendSeries}
                  chartOptions={trendOptions}
                  height={220}
                />
              ) : (
                <div
                  className="d-flex justify-content-center align-items-center"
                  style={{ height: 220, color: "#555" }}
                >
                  No data
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xl={4}>
          <Card
            className="custom-card h-100"
            style={{ background: "#16161a", border: "1px solid #2a2a35" }}
          >
            <Card.Header
              style={{
                background: "transparent",
                borderBottom: "1px solid #2a2a35",
              }}
            >
              <span className="fw-semibold" style={{ fontSize: "0.85rem" }}>
                Channel Mix
              </span>
            </Card.Header>
            <Card.Body>
              {loading ? (
                <div
                  className="d-flex justify-content-center align-items-center"
                  style={{ height: 220 }}
                >
                  <Spinner style={{ color: "#555" }} />
                </div>
              ) : channelMix.length > 0 ? (
                <>
                  <SpkApexcharts
                    type="donut"
                    chartSeries={channelSeries}
                    chartOptions={channelOptions}
                    height={200}
                  />
                  <div className="mt-2" style={{ fontSize: "0.78rem" }}>
                    {channelMix.map((c) => (
                      <div
                        key={c.channel}
                        className="d-flex justify-content-between mb-1"
                      >
                        <span style={{ color: "#aaa" }}>
                          <span style={{ color: channelColor(c.channel) }}>
                            ■{" "}
                          </span>
                          {c.channel}
                        </span>
                        <span style={{ color: "#fff" }}>
                          {c.orders.toLocaleString()} ({fmtPct(c.pct)})
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div
                  className="d-flex justify-content-center align-items-center"
                  style={{ height: 220, color: "#555" }}
                >
                  No data
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {/* Store Breakdown */}
      <Card
        className="custom-card"
        style={{ background: "#16161a", border: "1px solid #2a2a35" }}
      >
        <Card.Header
          style={{
            background: "transparent",
            borderBottom: "1px solid #2a2a35",
          }}
        >
          <span className="fw-semibold" style={{ fontSize: "0.85rem" }}>
            Store Breakdown
          </span>
        </Card.Header>
        <Card.Body className="p-0">
          {loading ? (
            <div className="d-flex justify-content-center p-4">
              <Spinner style={{ color: "#555" }} />
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <Table
                hover
                style={{
                  fontSize: "0.8rem",
                  color: "#ccc",
                  background: "transparent",
                  margin: 0,
                }}
              >
                <thead style={{ background: "#1a1a22", color: "#888" }}>
                  <tr>
                    <th style={{ padding: "10px 16px" }}>Store</th>
                    <th style={{ padding: "10px 16px" }}>Store Key</th>
                    <th style={{ padding: "10px 16px" }}>Orders</th>
                    <th style={{ padding: "10px 16px" }}>Revenue</th>
                    <th style={{ padding: "10px 16px" }}>Avg Order</th>
                    <th style={{ padding: "10px 16px" }}>Delivery %</th>
                  </tr>
                </thead>
                <tbody>
                  {stores.map((s) => (
                    <tr
                      key={s.storeKey}
                      style={{ borderBottom: "1px solid #1e1e24" }}
                    >
                      <td
                        style={{
                          padding: "9px 16px",
                          fontWeight: 600,
                          color: "#fff",
                        }}
                      >
                        {s.storeName.replace("Rusty Taco ", "")}
                      </td>
                      <td style={{ padding: "9px 16px" }}>
                        <Badge
                          style={{
                            background: "#2a2a35",
                            color: "#888",
                            fontSize: "0.72rem",
                          }}
                        >
                          {s.storeKey}
                        </Badge>
                      </td>
                      <td style={{ padding: "9px 16px" }}>
                        {s.orders.toLocaleString()}
                      </td>
                      <td style={{ padding: "9px 16px", color: "#22c55e" }}>
                        {fmtK(s.revenue)}
                      </td>
                      <td style={{ padding: "9px 16px", color: "#a78bfa" }}>
                        {fmt$(s.avgOrderValue)}
                      </td>
                      <td style={{ padding: "9px 16px" }}>
                        <div className="d-flex align-items-center gap-2">
                          <div
                            style={{
                              flex: 1,
                              height: 4,
                              background: "#1e1e2e",
                              borderRadius: 2,
                              minWidth: 60,
                            }}
                          >
                            <div
                              style={{
                                width: `${(s.deliveryPct * 100).toFixed(0)}%`,
                                height: "100%",
                                background: "#60a5fa",
                                borderRadius: 2,
                              }}
                            />
                          </div>
                          <span style={{ color: "#60a5fa", minWidth: 38 }}>
                            {fmtPct(s.deliveryPct)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {stores.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        style={{
                          padding: 24,
                          textAlign: "center",
                          color: "#555",
                        }}
                      >
                        No data — run the OLO ETL to load orders
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
          )}
        </Card.Body>
      </Card>
    </div>
  );
}
