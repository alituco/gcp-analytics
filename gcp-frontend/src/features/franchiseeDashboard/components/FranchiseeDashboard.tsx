import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, Form, Badge, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import DemographicPanel from "./DemographicPanel";
import AlertsPanel from "./AlertsPanel";

import { alertItems } from "../data/placeholderData";
import type { HeatmapPoint } from "../types";
import { apiGet } from "@/src/lib/api/client";

import type { FranchiseeTimeRange } from "../types";

// ── Dynamic imports (SSR unsafe) ────────────────────────────────────────────
const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  {
    ssr: false,
    loading: () => (
      <div
        className="d-flex justify-content-center align-items-center"
        style={{ height: 280 }}
      >
        <span className="text-muted" style={{ fontSize: "0.8rem" }}>
          Loading chart…
        </span>
      </div>
    ),
  },
);

const TrafficMap = dynamic(() => import("./TrafficMapInner"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex justify-content-center align-items-center rounded-3"
      style={{ height: "308px", background: "#1e1e22" }}
    >
      <span className="text-muted" style={{ fontSize: "0.8rem" }}>
        Loading map…
      </span>
    </div>
  ),
});

// ── API types ────────────────────────────────────────────────────────────────
interface KpiItem {
  label: string;
  value: number;
  format: "currency" | "number" | "percent";
  yoyChange: number;
  wowChange: number;
}

interface DailyPoint {
  date: string;
  sales: number;
  transactions: number;
}

interface StoreOption {
  storeId: number;
  storeName: string;
  state: string;
  city: string;
  lat: number;
  lng: number;
}

interface FranchiseeKpisResponse {
  period: string;
  dateRange: { start: string; end: string };
  kpis: KpiItem[];
  dailyTrend: DailyPoint[];
  stores: StoreOption[];
}

async function fetchFranchiseeKpis(
  period: FranchiseeTimeRange,
  storeId?: number,
): Promise<FranchiseeKpisResponse> {
  const qs = storeId
    ? `?period=${period}&storeId=${storeId}`
    : `?period=${period}`;
  return apiGet<FranchiseeKpisResponse>(`/api/rusty/franchisee-kpis${qs}`);
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function formatValue(
  value: number,
  format: "currency" | "number" | "percent",
): string {
  if (format === "currency") {
    if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
    if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
    return `$${value.toFixed(2)}`;
  }
  if (format === "percent") return `${value.toFixed(1)}%`;
  return value.toLocaleString();
}

// ── Component ────────────────────────────────────────────────────────────────
const FranchiseeDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<FranchiseeTimeRange>("1M");
  const [selectedStoreId, setSelectedStoreId] = useState<number | undefined>(
    undefined,
  );
  const [data, setData] = useState<FranchiseeKpisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFoot, setShowFoot] = useState(true);
  const [showVehicle, setShowVehicle] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetchFranchiseeKpis(timeRange, selectedStoreId)
      .then(setData)
      .catch((e) => console.error("[FranchiseeDashboard]", e))
      .finally(() => setLoading(false));
  }, [timeRange, selectedStoreId]);

  const selectedStore = useMemo(
    () =>
      data?.stores.find((s) => s.storeId === selectedStoreId) ??
      data?.stores[0] ??
      null,
    [data, selectedStoreId],
  );

  const restaurantInfo = useMemo(
    () => ({
      id: selectedStore ? String(selectedStore.storeId) : "—",
      name: selectedStore?.storeName ?? "Rusty Taco",
      address: selectedStore
        ? `${selectedStore.city}, ${selectedStore.state}`
        : "",
      lat:
        selectedStore?.lat && selectedStore.lat !== 0
          ? selectedStore.lat
          : 32.8278,
      lng:
        selectedStore?.lng && selectedStore.lng !== 0
          ? selectedStore.lng
          : -96.8289,
      openDate: "",
      owner: "",
    }),
    [selectedStore],
  );

  // Generate heatmap circles around the selected store location
  const heatmapPoints = useMemo((): HeatmapPoint[] => {
    const lat =
      selectedStore?.lat && selectedStore.lat !== 0
        ? selectedStore.lat
        : 32.8278;
    const lng =
      selectedStore?.lng && selectedStore.lng !== 0
        ? selectedStore.lng
        : -96.8289;
    const clusters = [
      { dLat: 0, dLng: 0, radius: 0.002, count: 30, base: 0.9 },
      { dLat: 0.004, dLng: -0.003, radius: 0.003, count: 20, base: 0.6 },
      { dLat: -0.005, dLng: 0.002, radius: 0.002, count: 15, base: 0.5 },
      { dLat: 0.006, dLng: 0.005, radius: 0.004, count: 25, base: 0.7 },
      { dLat: -0.003, dLng: -0.006, radius: 0.003, count: 18, base: 0.55 },
    ];
    const pts: HeatmapPoint[] = [];
    for (const c of clusters) {
      for (let i = 0; i < c.count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * c.radius;
        pts.push({
          lat: lat + c.dLat + Math.cos(angle) * r,
          lng: lng + c.dLng + Math.sin(angle) * r,
          intensity: c.base * (0.7 + Math.random() * 0.3),
        });
      }
    }
    return pts;
  }, [selectedStore?.lat, selectedStore?.lng]);

  // Daily trend chart
  const trendOptions: ApexCharts.ApexOptions = useMemo(
    () => ({
      chart: {
        type: "area",
        background: "transparent",
        toolbar: { show: false },
      },
      colors: ["#6366f1"],
      stroke: { width: 2, curve: "smooth" },
      fill: {
        type: "gradient",
        gradient: {
          shade: "dark",
          type: "vertical",
          opacityFrom: 0.35,
          opacityTo: 0.02,
        },
      },
      xaxis: {
        categories: data?.dailyTrend.map((d) => d.date.slice(5)) ?? [],
        labels: {
          style: { colors: "#6e829f", fontSize: "10px" },
          rotate: -30,
          hideOverlappingLabels: true,
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        labels: {
          style: { colors: "#6e829f" },
          formatter: (v: number) => `$${(v / 1000).toFixed(1)}K`,
        },
      },
      grid: { borderColor: "rgba(255,255,255,0.04)", strokeDashArray: 4 },
      tooltip: {
        theme: "dark",
        y: {
          formatter: (v: number) =>
            `$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
        },
      },
      dataLabels: { enabled: false },
      markers: { size: 0 },
    }),
    [data?.dailyTrend],
  );

  const trendSeries = useMemo(
    () => [
      {
        name: "Net Sales",
        data: data?.dailyTrend.map((d) => Math.round(d.sales)) ?? [],
      },
    ],
    [data?.dailyTrend],
  );

  return (
    <Fragment>
      <Seo title="Franchisee Dashboard" />

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-4">
        <div>
          <h5 className="mb-0 fw-semibold" style={{ color: "#cdd5e0" }}>
            Franchisee Dashboard
          </h5>
          <div className="d-flex align-items-center gap-2 mt-1">
            <i
              className="ri-map-pin-2-line"
              style={{ color: "#6e829f", fontSize: "0.8rem" }}
            />
            <span style={{ fontSize: "0.78rem", color: "#6e829f" }}>
              {restaurantInfo.name}
            </span>
            {data && (
              <Badge bg="secondary" style={{ fontSize: "0.68rem" }}>
                {data.dateRange.start} → {data.dateRange.end}
              </Badge>
            )}
          </div>
        </div>

        <div className="d-flex flex-wrap gap-2 align-items-center">
          {/* Store selector */}
          <Form.Select
            size="sm"
            value={selectedStoreId ?? ""}
            onChange={(e) =>
              setSelectedStoreId(
                e.target.value ? Number(e.target.value) : undefined,
              )
            }
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
              maxWidth: 220,
            }}
          >
            <option value="">All Stores</option>
            {(data?.stores ?? []).map((s) => (
              <option key={s.storeId} value={s.storeId}>
                {s.storeName}
              </option>
            ))}
          </Form.Select>

          <Form.Select
            size="sm"
            value={timeRange}
            onChange={(e) =>
              setTimeRange(e.target.value as FranchiseeTimeRange)
            }
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
            }}
          >
            <option value="1D">Today</option>
            <option value="1W">Last 7 Days</option>
            <option value="1M">Last 30 Days</option>
            <option value="3M">Last 90 Days</option>
            <option value="YTD">Year-to-Date</option>
            <option value="1Y">Last 12 Months</option>
          </Form.Select>
        </div>
      </div>

      {/* ── KPI Row ─────────────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        {loading ? (
          <Col xs={12} className="text-center py-4">
            <Spinner animation="border" size="sm" variant="secondary" />
            <span className="ms-2 text-muted" style={{ fontSize: "0.85rem" }}>
              Loading…
            </span>
          </Col>
        ) : (
          (data?.kpis ?? []).map((kpi, i) => (
            <Col key={i} xs={12} sm={6} md={4} lg={2}>
              <Card className="custom-card h-100">
                <Card.Body className="p-3">
                  <div
                    style={{
                      fontSize: "0.72rem",
                      color: "#6e829f",
                      marginBottom: 4,
                    }}
                  >
                    {kpi.label}
                  </div>
                  <div
                    className="fw-bold"
                    style={{
                      fontSize: "1.25rem",
                      color: "#cdd5e0",
                      lineHeight: 1.2,
                    }}
                  >
                    {formatValue(kpi.value, kpi.format)}
                  </div>
                  <div className="d-flex gap-2 mt-2">
                    <span
                      className="d-flex align-items-center gap-1"
                      style={{
                        fontSize: "0.7rem",
                        color: kpi.yoyChange >= 0 ? "#10b981" : "#ef4444",
                      }}
                    >
                      <i
                        className={
                          kpi.yoyChange >= 0
                            ? "ri-arrow-up-s-fill"
                            : "ri-arrow-down-s-fill"
                        }
                      />
                      {Math.abs(kpi.yoyChange).toFixed(1)}% YoY
                    </span>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))
        )}
      </Row>

      {/* ── Map + Daily Sales Trend ──────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={7}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between">
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-map-2-line me-2 text-primary" />
                Store Location
              </Card.Title>
              <div className="d-flex gap-3" style={{ fontSize: "0.75rem" }}>
                <label
                  className="d-flex align-items-center gap-1"
                  style={{ cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={showFoot}
                    onChange={(e) => setShowFoot(e.target.checked)}
                    style={{ accentColor: "#6366f1" }}
                  />
                  <span style={{ color: "#6e829f" }}>Foot</span>
                </label>
                <label
                  className="d-flex align-items-center gap-1"
                  style={{ cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={showVehicle}
                    onChange={(e) => setShowVehicle(e.target.checked)}
                    style={{ accentColor: "#f59e0b" }}
                  />
                  <span style={{ color: "#6e829f" }}>Vehicle</span>
                </label>
              </div>
            </Card.Header>
            <Card.Body className="p-0" style={{ height: 340 }}>
              <TrafficMap
                restaurant={restaurantInfo}
                heatmapPoints={heatmapPoints}
                showFoot={showFoot}
                showVehicle={showVehicle}
              />
            </Card.Body>
          </Card>
        </Col>

        <Col xs={12} lg={5}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-line-chart-line me-2 text-success" />
                Daily Net Sales
              </Card.Title>
            </Card.Header>
            <Card.Body className="p-3">
              {loading ? (
                <div
                  className="d-flex justify-content-center align-items-center"
                  style={{ height: 295 }}
                >
                  <Spinner animation="border" size="sm" variant="secondary" />
                </div>
              ) : (
                <SpkApexcharts
                  chartOptions={trendOptions}
                  chartSeries={trendSeries}
                  type="area"
                  height={295}
                />
              )}
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {/* ── Demographics + Alerts ────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={7}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-group-line me-2 text-info" />
                Customer Segments
                <Badge
                  bg="secondary"
                  className="ms-2"
                  style={{ fontSize: "0.62rem" }}
                >
                  Simulated
                </Badge>
              </Card.Title>
            </Card.Header>
            <Card.Body className="p-3">
              <DemographicPanel
                segments={[
                  {
                    type: "Corporate Lunch",
                    percentage: 38,
                    avgOrderValue: 14.2,
                    visitFrequencyDays: 7,
                    color: "#6366f1",
                  },
                  {
                    type: "Weekend Family",
                    percentage: 27,
                    avgOrderValue: 18.6,
                    visitFrequencyDays: 21,
                    color: "#10b981",
                  },
                  {
                    type: "Regular Diner",
                    percentage: 22,
                    avgOrderValue: 11.4,
                    visitFrequencyDays: 10,
                    color: "#f59e0b",
                  },
                  {
                    type: "Late Night",
                    percentage: 13,
                    avgOrderValue: 9.8,
                    visitFrequencyDays: 14,
                    color: "#ec4899",
                  },
                ]}
              />
            </Card.Body>
          </Card>
        </Col>
        <Col xs={12} lg={5}>
          <AlertsPanel alerts={alertItems} />
        </Col>
      </Row>
    </Fragment>
  );
};

export default FranchiseeDashboard;
