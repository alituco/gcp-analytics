import React, { Fragment, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Badge, Card, Col, Form, Row, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import AlertsPanel from "./AlertsPanel";
import { apiGet } from "@/src/lib/api/client";
import type { AlertItem, HeatmapPoint } from "../types";

// ── Dynamic imports (SSR-unsafe) ─────────────────────────────────────────────
const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  {
    ssr: false,
    loading: () => (
      <div
        className="d-flex justify-content-center align-items-center"
        style={{ height: 260 }}
      >
        <Spinner animation="border" size="sm" variant="secondary" />
      </div>
    ),
  },
);

const TrafficMap = dynamic(() => import("./TrafficMapInner"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex justify-content-center align-items-center rounded-3"
      style={{ height: "100%", background: "#1e1e22" }}
    >
      <Spinner animation="border" size="sm" variant="secondary" />
    </div>
  ),
});

// ── API types ─────────────────────────────────────────────────────────────────
type TimeRange = "1W" | "1M" | "3M" | "YTD" | "1Y";

interface DashboardStore {
  storeId: number;
  storeName: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
}

interface DashboardKpi {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number;
  format: "currency" | "number" | "percent";
}

interface DailyPoint {
  date: string;
  sales: number;
  traffic: number;
}

interface DashboardResponse {
  asOf: string;
  dateRange: { start: string; end: string };
  stores: DashboardStore[];
  kpis: DashboardKpi[];
  dailyTrend: DailyPoint[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function fmtValue(value: number, format: DashboardKpi["format"]): string {
  if (format === "currency") {
    if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
    if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
    return `$${value.toFixed(2)}`;
  }
  if (format === "percent") return `${value.toFixed(1)}%`;
  return value.toLocaleString();
}

// ── Component ─────────────────────────────────────────────────────────────────
const FranchiseeDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<TimeRange>("1M");
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Empty until traffic data is uploaded
  const heatmapPoints: HeatmapPoint[] = [];
  const alerts: AlertItem[] = [];

  useEffect(() => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({
      asOf: today(),
      range: timeRange,
      ...(selectedStoreId != null ? { storeId: String(selectedStoreId) } : {}),
    });
    apiGet<DashboardResponse>(`/api/rusty/franchisee-dashboard?${qs}`)
      .then(setData)
      .catch((e: unknown) => {
        console.error("[FranchiseeDashboard]", e);
        setError("Failed to load dashboard data.");
      })
      .finally(() => setLoading(false));
  }, [timeRange, selectedStoreId]);

  const selectedStore = useMemo(
    () =>
      data?.stores.find((s) => s.storeId === selectedStoreId) ??
      data?.stores[0] ??
      null,
    [data, selectedStoreId],
  );

  // Default Dallas coords until lat/lng is populated in store_site_profile
  const DEFAULT_LAT = 32.8278;
  const DEFAULT_LNG = -96.8289;
  const storeLat = selectedStore?.lat ?? DEFAULT_LAT;
  const storeLng = selectedStore?.lng ?? DEFAULT_LNG;
  const hasCoords = selectedStore?.lat != null && selectedStore?.lng != null;

  const restaurant = useMemo(
    () => ({
      id: String(selectedStore?.storeId ?? ""),
      name: selectedStore?.storeName ?? "Rusty Taco",
      address: selectedStore?.address ?? "",
      lat: storeLat,
      lng: storeLng,
      openDate: "",
      owner: "",
    }),
    [selectedStore, storeLat, storeLng],
  );

  // Daily trend chart config
  const trendDates = data?.dailyTrend.map((d) => d.date.slice(5)) ?? [];
  const trendSales = data?.dailyTrend.map((d) => Math.round(d.sales)) ?? [];

  const trendOptions: ApexCharts.ApexOptions = useMemo(
    () => ({
      chart: {
        type: "area",
        background: "transparent",
        toolbar: { show: false },
        animations: { enabled: false },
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
        categories: trendDates,
        labels: {
          style: { colors: "#e5e7eb", fontSize: "10px" },
          rotate: -30,
          hideOverlappingLabels: true,
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        labels: {
          style: { colors: "#e5e7eb" },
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trendDates.join(",")],
  );

  const trendSeries = useMemo(
    () => [{ name: "Net Sales", data: trendSales }],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trendSales.join(",")],
  );

  return (
    <Fragment>
      <Seo title="Franchisee Dashboard" />

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-4">
        <div>
          <h5 className="mb-0 fw-semibold" style={{ color: "#cdd5e0" }}>
            {selectedStore?.storeName ?? "Franchisee Dashboard"}
          </h5>
          <div className="d-flex align-items-center gap-2 mt-1">
            {selectedStore?.address && (
              <>
                <i
                  className="ri-map-pin-2-line"
                  style={{ color: "#e5e7eb", fontSize: "0.8rem" }}
                />
                <span style={{ fontSize: "0.78rem", color: "#e5e7eb" }}>
                  {selectedStore.address}
                </span>
              </>
            )}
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
              setSelectedStoreId(e.target.value ? Number(e.target.value) : null)
            }
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
              minWidth: 160,
              maxWidth: 240,
            }}
          >
            {(data?.stores ?? []).length > 1 && (
              <option value="">All Stores</option>
            )}
            {(data?.stores ?? []).map((s) => (
              <option key={s.storeId} value={s.storeId}>
                {s.storeName}
              </option>
            ))}
          </Form.Select>

          {/* Time range */}
          <Form.Select
            size="sm"
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
            }}
          >
            <option value="1W">Last 7 Days</option>
            <option value="1M">Last 30 Days</option>
            <option value="3M">Last 90 Days</option>
            <option value="YTD">Year-to-Date</option>
            <option value="1Y">Last 12 Months</option>
          </Form.Select>
        </div>
      </div>

      {/* ── Error state ─────────────────────────────────────────────────────── */}
      {error && (
        <div
          className="rounded-3 p-3 mb-4"
          style={{
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.2)",
            color: "#f87171",
            fontSize: "0.85rem",
          }}
        >
          <i className="ri-error-warning-line me-2" />
          {error}
        </div>
      )}

      {/* ── KPI Cards ───────────────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        {loading ? (
          <Col xs={12} className="text-center py-4">
            <Spinner animation="border" size="sm" variant="secondary" />
            <span
              className="ms-2"
              style={{ fontSize: "0.85rem", color: "#e5e7eb" }}
            >
              Loading…
            </span>
          </Col>
        ) : (
          (data?.kpis ?? []).map((kpi, i) => (
            <Col key={i} xs={12} sm={6} md={4}>
              <Card className="custom-card h-100">
                <Card.Body className="p-3">
                  <div
                    style={{
                      fontSize: "0.72rem",
                      color: "#e5e7eb",
                      marginBottom: 4,
                    }}
                  >
                    {kpi.label}
                  </div>
                  <div
                    className="fw-bold"
                    style={{
                      fontSize: "1.4rem",
                      color: "#cdd5e0",
                      lineHeight: 1.2,
                    }}
                  >
                    {fmtValue(kpi.value, kpi.format)}
                  </div>
                  <div className="d-flex align-items-center gap-1 mt-2">
                    <i
                      className={
                        kpi.changePercent >= 0
                          ? "ri-arrow-up-s-fill"
                          : "ri-arrow-down-s-fill"
                      }
                      style={{
                        color: kpi.changePercent >= 0 ? "#10b981" : "#ef4444",
                        fontSize: "1rem",
                      }}
                    />
                    <span
                      style={{
                        fontSize: "0.72rem",
                        color: kpi.changePercent >= 0 ? "#10b981" : "#ef4444",
                      }}
                    >
                      {Math.abs(kpi.changePercent).toFixed(1)}% vs prior year
                    </span>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))
        )}
      </Row>

      {/* ── Map + Daily Trend ───────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={5}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between">
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-map-2-line me-2 text-primary" />
                Store Location
              </Card.Title>
              {!hasCoords && (
                <span
                  style={{
                    fontSize: "0.68rem",
                    color: "#e5e7eb",
                    background: "rgba(255,255,255,0.04)",
                    padding: "2px 8px",
                    borderRadius: 4,
                  }}
                >
                  No coords yet
                </span>
              )}
            </Card.Header>
            <Card.Body
              className="p-0"
              style={{ height: 340, position: "relative" }}
            >
              {hasCoords ? (
                <TrafficMap
                  restaurant={restaurant}
                  heatmapPoints={heatmapPoints}
                  showFoot={false}
                  showVehicle={false}
                />
              ) : (
                <div
                  className="d-flex flex-column align-items-center justify-content-center h-100 gap-2"
                  style={{
                    color: "#e5e7eb",
                    fontSize: "0.82rem",
                    opacity: 0.5,
                  }}
                >
                  <i className="ri-map-pin-line" style={{ fontSize: "2rem" }} />
                  <span>Awaiting lat/lng in store_site_profile</span>
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xs={12} lg={7}>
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
              ) : trendSales.length === 0 ? (
                <div
                  className="d-flex flex-column align-items-center justify-content-center gap-2"
                  style={{
                    height: 295,
                    color: "#e5e7eb",
                    fontSize: "0.82rem",
                    opacity: 0.5,
                  }}
                >
                  <i
                    className="ri-bar-chart-2-line"
                    style={{ fontSize: "2rem" }}
                  />
                  No sales data for this period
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

      {/* ── Alerts ──────────────────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12}>
          <AlertsPanel alerts={alerts} />
        </Col>
      </Row>
    </Fragment>
  );
};

export default FranchiseeDashboard;
