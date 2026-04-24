/**
 * MomosGuestSentiment
 *
 * Two panels:
 *  1. Star distribution donut / stacked bar for each store
 *  2. Avg rating trend line over time (from trend data)
 *
 * Uses ApexCharts (already in the project).
 */
import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row } from "react-bootstrap";
import type { MomosStore, BackendMomosTrendPoint } from "../api/momosApi";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface Props {
  stores: MomosStore[];
  trend: BackendMomosTrendPoint[];
}

// ── Star distribution (aggregate across all stores) ────────────────────────

function StarDistributionChart({ stores }: { stores: MomosStore[] }) {
  const totals = useMemo(() => {
    let s5 = 0,
      s4 = 0,
      s3 = 0,
      s2 = 0,
      s1 = 0;
    for (const s of stores) {
      s5 += s.stars5 ?? 0;
      s4 += s.stars4 ?? 0;
      s3 += s.stars3 ?? 0;
      s2 += s.stars2 ?? 0;
      s1 += s.stars1 ?? 0;
    }
    return [s5, s4, s3, s2, s1];
  }, [stores]);

  const total = totals.reduce((a, b) => a + b, 0);

  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "donut",
      background: "transparent",
      toolbar: { show: false },
    },
    labels: ["5 ★", "4 ★", "3 ★", "2 ★", "1 ★"],
    colors: ["#10b981", "#34d399", "#f59e0b", "#f97316", "#ef4444"],
    legend: {
      show: true,
      position: "bottom",
      labels: { colors: "#cdd5e0" },
      fontSize: "11px",
    },
    dataLabels: {
      enabled: true,
      style: { colors: ["#fff"], fontSize: "10px" },
      formatter: (v: number) => `${v.toFixed(0)}%`,
    },
    plotOptions: {
      pie: {
        donut: {
          size: "60%",
          labels: {
            show: true,
            total: {
              show: true,
              label: "Reviews",
              color: "#6e829f",
              fontSize: "11px",
              formatter: () => total.toLocaleString(),
            },
          },
        },
      },
    },
    tooltip: {
      theme: "dark",
      y: {
        formatter: (v: number) =>
          `${v.toLocaleString()} (${total ? ((v / total) * 100).toFixed(1) : 0}%)`,
      },
    },
    stroke: { width: 2, colors: ["#19191c"] },
  };

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-star-smile-line me-2 text-warning" />
          Star Distribution — All Stores
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
          {total.toLocaleString()} total reviews across {stores.length}{" "}
          locations
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={totals}
          type="donut"
          height={260}
        />
      </Card.Body>
    </Card>
  );
}

// ── Rating trend sparkline ─────────────────────────────────────────────────

function RatingTrendChart({ trend }: { trend: BackendMomosTrendPoint[] }) {
  const categories = trend.map((t) => t.period_end);
  const ratings = trend.map((t) => parseFloat(t.avg_rating.toFixed(3)));
  const csats = trend.map((t) =>
    t.avg_csat !== null ? parseFloat(t.avg_csat.toFixed(1)) : null,
  );

  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "line",
      background: "transparent",
      toolbar: { show: false },
      animations: { enabled: true, speed: 600 },
    },
    stroke: { curve: "smooth", width: [3, 2] },
    colors: ["#f59e0b", "#6366f1"],
    xaxis: {
      categories,
      labels: { style: { colors: "#6e829f", fontSize: "10px" } },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: [
      {
        title: {
          text: "Avg Rating",
          style: { color: "#6e829f", fontSize: "11px" },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (v: number) => v.toFixed(2),
        },
        min: 3.5,
        max: 5,
      },
      {
        opposite: true,
        title: {
          text: "CSAT %",
          style: { color: "#6e829f", fontSize: "11px" },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (v: number) => `${v.toFixed(0)}%`,
        },
        min: 60,
        max: 100,
      },
    ],
    grid: {
      borderColor: "rgba(255,255,255,0.04)",
      strokeDashArray: 4,
    },
    markers: { size: 4, strokeWidth: 0 },
    legend: {
      show: true,
      position: "top",
      labels: { colors: "#cdd5e0" },
      fontSize: "11px",
    },
    tooltip: { theme: "dark", shared: true, intersect: false },
    dataLabels: { enabled: false },
  };

  const series = [
    { name: "Avg Rating", type: "line", data: ratings },
    {
      name: "CSAT %",
      type: "line",
      data: csats as number[],
    },
  ];

  if (!trend.length) {
    return (
      <Card className="custom-card h-100">
        <Card.Body
          className="p-4 text-center"
          style={{ fontSize: "0.82rem", color: "#6e829f" }}
        >
          <i className="ri-line-chart-line fs-3 mb-2 d-block" />
          Rating trend will appear once multiple periods are loaded.
        </Card.Body>
      </Card>
    );
  }

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-line-chart-line me-2 text-info" />
          Rating Trend Over Time
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
          Avg rating (left) · CSAT % (right) · {trend.length} periods
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={series}
          type="line"
          height={260}
        />
      </Card.Body>
    </Card>
  );
}

// ── Channel breakdown bar ──────────────────────────────────────────────────

function ChannelBreakdownChart({ stores }: { stores: MomosStore[] }) {
  const channels = useMemo(() => {
    let onlineRev = 0,
      thirdPd = 0,
      surveys = 0;
    for (const s of stores) {
      onlineRev += s.reviewsOnlineRep ?? 0;
      thirdPd += s.reviews3pd ?? 0;
      surveys += s.reviewsSurveys ?? 0;
    }
    return { onlineRev, thirdPd, surveys };
  }, [stores]);

  const channelRatings = useMemo(() => {
    let sumOnline = 0,
      cntOnline = 0;
    let sum3pd = 0,
      cnt3pd = 0;
    let sumSurveys = 0,
      cntSurveys = 0;
    for (const s of stores) {
      if (s.avgRatingOnlineRep !== null) {
        sumOnline += s.avgRatingOnlineRep;
        cntOnline++;
      }
      if (s.avgRating3pd !== null) {
        sum3pd += s.avgRating3pd;
        cnt3pd++;
      }
      if (s.avgRatingSurveys !== null) {
        sumSurveys += s.avgRatingSurveys;
        cntSurveys++;
      }
    }
    return {
      onlineRep: cntOnline ? sumOnline / cntOnline : 0,
      thirdPd: cnt3pd ? sum3pd / cnt3pd : 0,
      surveys: cntSurveys ? sumSurveys / cntSurveys : 0,
    };
  }, [stores]);

  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "bar",
      background: "transparent",
      toolbar: { show: false },
      animations: { enabled: true, speed: 500 },
    },
    plotOptions: {
      bar: {
        borderRadius: 5,
        horizontal: false,
        columnWidth: "50%",
        distributed: true,
      },
    },
    colors: ["#6366f1", "#f59e0b", "#10b981"],
    xaxis: {
      categories: ["Online Rep", "3rd Party Delivery", "Surveys"],
      labels: { style: { colors: "#6e829f", fontSize: "11px" } },
      axisBorder: { show: false },
      axisTicks: { show: false },
    },
    yaxis: {
      title: {
        text: "Avg Rating",
        style: { color: "#6e829f", fontSize: "11px" },
      },
      labels: {
        style: { colors: "#6e829f" },
        formatter: (v: number) => v.toFixed(2),
      },
      min: 3.5,
      max: 5,
    },
    grid: { borderColor: "rgba(255,255,255,0.04)", strokeDashArray: 4 },
    dataLabels: {
      enabled: true,
      style: { colors: ["#cdd5e0"], fontSize: "11px" },
      formatter: (v: number) => v.toFixed(2),
    },
    tooltip: {
      theme: "dark",
      y: {
        formatter: (v: number) => v.toFixed(3),
        title: { formatter: () => "Avg Rating" },
      },
      custom: ({
        dataPointIndex,
      }: {
        seriesIndex: number;
        dataPointIndex: number;
        w: unknown;
      }) => {
        const labels = ["Online Rep", "3rd Party Delivery", "Surveys"];
        const counts = [channels.onlineRev, channels.thirdPd, channels.surveys];
        const ratings = [
          channelRatings.onlineRep,
          channelRatings.thirdPd,
          channelRatings.surveys,
        ];
        return `
          <div style="background:#1e1e22;border:1px solid rgba(255,255,255,0.1);padding:10px 14px;border-radius:8px;font-size:12px">
            <div style="color:#cdd5e0;font-weight:600;margin-bottom:4px">${labels[dataPointIndex] ?? ""}</div>
            <div style="color:#6e829f">Rating: <span style="color:#f59e0b">${(ratings[dataPointIndex] ?? 0).toFixed(2)} ★</span></div>
            <div style="color:#6e829f">Reviews: <span style="color:#cdd5e0">${(counts[dataPointIndex] ?? 0).toLocaleString()}</span></div>
          </div>
        `;
      },
    },
    legend: { show: false },
  };

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-apps-2-line me-2 text-primary" />
          Avg Rating by Channel
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
          Online reviews · 3PD (UberEats/DoorDash/etc.) · In-restaurant surveys
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={[
            {
              name: "Avg Rating",
              data: [
                parseFloat(channelRatings.onlineRep.toFixed(3)),
                parseFloat(channelRatings.thirdPd.toFixed(3)),
                parseFloat(channelRatings.surveys.toFixed(3)),
              ],
            },
          ]}
          type="bar"
          height={220}
        />
        <div
          className="d-flex justify-content-around mt-2"
          style={{ fontSize: "0.72rem", color: "#6e829f" }}
        >
          <span>
            <span style={{ color: "#6366f1" }}>●</span> Online:{" "}
            {channels.onlineRev.toLocaleString()} reviews
          </span>
          <span>
            <span style={{ color: "#f59e0b" }}>●</span> 3PD:{" "}
            {channels.thirdPd.toLocaleString()} reviews
          </span>
          <span>
            <span style={{ color: "#10b981" }}>●</span> Surveys:{" "}
            {channels.surveys.toLocaleString()} reviews
          </span>
        </div>
      </Card.Body>
    </Card>
  );
}

// ── Main export ────────────────────────────────────────────────────────────

const MomosGuestSentiment: React.FC<Props> = ({ stores, trend }) => {
  if (!stores.length) return null;

  return (
    <>
      <Row className="g-3 mb-4">
        <Col xs={12} lg={4}>
          <StarDistributionChart stores={stores} />
        </Col>
        <Col xs={12} lg={8}>
          <RatingTrendChart trend={trend} />
        </Col>
      </Row>
      <Row className="g-3 mb-4">
        <Col xs={12} lg={6}>
          <ChannelBreakdownChart stores={stores} />
        </Col>
        <Col xs={12} lg={6}>
          <TopBottomStores stores={stores} />
        </Col>
      </Row>
    </>
  );
};

// ── Top/Bottom stores ──────────────────────────────────────────────────────

function TopBottomStores({ stores }: { stores: MomosStore[] }) {
  const sorted = [...stores]
    .filter((s) => s.avgRating > 0)
    .sort((a, b) => b.avgRating - a.avgRating);

  const top = sorted.slice(0, 5);
  const bottom = sorted.slice(-5).reverse();

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-award-line me-2 text-success" />
          Top &amp; Bottom Performers
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
          by avg guest rating
        </div>
      </Card.Header>
      <Card.Body className="p-3">
        <div style={{ fontSize: "0.75rem" }}>
          <div
            style={{
              color: "#6e829f",
              marginBottom: 6,
              fontWeight: 600,
              textTransform: "uppercase",
              fontSize: "0.65rem",
              letterSpacing: 1,
            }}
          >
            Top 5
          </div>
          {top.map((s, i) => (
            <div
              key={s.outletId}
              className="d-flex align-items-center justify-content-between mb-1"
            >
              <div style={{ color: "#cdd5e0" }}>
                <span
                  style={{ color: "#10b981", marginRight: 6, fontWeight: 700 }}
                >
                  {i + 1}.
                </span>
                {s.storeName}
              </div>
              <div style={{ color: "#f59e0b", fontWeight: 600 }}>
                {s.avgRating.toFixed(2)} ★
              </div>
            </div>
          ))}

          <div
            style={{
              borderTop: "1px solid rgba(255,255,255,0.06)",
              margin: "10px 0",
            }}
          />
          <div
            style={{
              color: "#6e829f",
              marginBottom: 6,
              fontWeight: 600,
              textTransform: "uppercase",
              fontSize: "0.65rem",
              letterSpacing: 1,
            }}
          >
            Bottom 5
          </div>
          {bottom.map((s, i) => (
            <div
              key={s.outletId}
              className="d-flex align-items-center justify-content-between mb-1"
            >
              <div style={{ color: "#cdd5e0" }}>
                <span style={{ color: "#ef4444", marginRight: 6 }}>
                  {sorted.length - i}.
                </span>
                {s.storeName}
              </div>
              <div style={{ color: "#f59e0b", fontWeight: 600 }}>
                {s.avgRating.toFixed(2)} ★
              </div>
            </div>
          ))}
        </div>
      </Card.Body>
    </Card>
  );
}

export default MomosGuestSentiment;
