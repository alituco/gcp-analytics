import React, { Fragment, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Badge, Card, Col, Form, Row, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import AlertsPanel from "./AlertsPanel";
import ZuestimatePanelComponent from "./ZuestimatePanelComponent";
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
type TrafficPeriod =
  | "avg_weekday"
  | "avg_weekend"
  | "early_morning"
  | "morning"
  | "midday"
  | "afternoon";

const TRAFFIC_PERIOD_LABELS: Record<TrafficPeriod, string> = {
  avg_weekday: "Avg Weekday",
  avg_weekend: "Avg Weekend",
  early_morning: "Early Morning (5–8am)",
  morning: "Morning (8–11am)",
  midday: "Midday (11am–2pm)",
  afternoon: "Afternoon (2–5pm)",
};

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

export interface ZuestimateSummary {
  storeId: number;
  storeName: string;
  predictedAuv: number;
  actualAuv: number | null;
  confidenceLow: number | null;
  confidenceHigh: number | null;
  variancePct: number | null;
  dataAsOf: string;
}

interface DashboardResponse {
  asOf: string;
  dateRange: { start: string; end: string };
  stores: DashboardStore[];
  kpis: DashboardKpi[];
  dailyTrend: DailyPoint[];
  zeustimate: ZuestimateSummary[];
}

interface TrafficTile {
  lat: number;
  lng: number;
  avg_weekday: number | null;
  avg_weekend: number | null;
  early_morning: number | null;
  morning: number | null;
  midday: number | null;
  afternoon: number | null;
}

interface TrafficResponse {
  storeId: number;
  tiles: TrafficTile[];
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

/**
 * Normalize raw tile counts per selected period to 0–1 intensity.
 * Done client-side so switching periods needs no API round-trip.
 */
function tilesToHeatmap(
  tiles: TrafficTile[],
  period: TrafficPeriod,
): HeatmapPoint[] {
  if (tiles.length === 0) return [];
  const vals = tiles.map((t) => t[period] ?? 0);
  const max = Math.max(...vals);
  if (max === 0) return [];
  return tiles
    .filter((_, i) => vals[i] > 0)
    .map((t, i) => ({
      lat: t.lat,
      lng: t.lng,
      intensity: vals[i] / max,
    }));
}

// ── KPI alert thresholds ──────────────────────────────────────────────────────
function buildKpiAlerts(kpis: DashboardKpi[], storeName: string): AlertItem[] {
  const alerts: AlertItem[] = [];
  const now = new Date().toISOString().slice(0, 10);

  for (const kpi of kpis) {
    const { label, value, changePercent } = kpi;

    if (label === "Net Sales") {
      if (changePercent <= -20) {
        alerts.push({
          id: `kpi-sales-danger`,
          severity: "danger",
          title: "Revenue Alert",
          message: `${storeName} net sales are down ${Math.abs(changePercent).toFixed(1)}% vs prior year. Immediate attention recommended.`,
          metric: "Net Sales YoY",
          current: changePercent,
          threshold: -20,
          timestamp: now,
        });
      } else if (changePercent <= -10) {
        alerts.push({
          id: `kpi-sales-warn`,
          severity: "warning",
          title: "Revenue Declining",
          message: `${storeName} net sales are down ${Math.abs(changePercent).toFixed(1)}% vs prior year. Monitor closely.`,
          metric: "Net Sales YoY",
          current: changePercent,
          threshold: -10,
          timestamp: now,
        });
      } else if (changePercent >= 20) {
        alerts.push({
          id: `kpi-sales-success`,
          severity: "success",
          title: "Strong Revenue Growth",
          message: `${storeName} net sales are up ${changePercent.toFixed(1)}% vs prior year. Great momentum.`,
          metric: "Net Sales YoY",
          current: changePercent,
          threshold: 20,
          timestamp: now,
        });
      }
    }

    if (label === "Avg Check") {
      if (value < 10) {
        alerts.push({
          id: `kpi-check-danger`,
          severity: "danger",
          title: "Low Average Check",
          message: `${storeName} average check ($${value.toFixed(2)}) is below the $10 floor. Check for discounting or product mix issues.`,
          metric: "Avg Check",
          current: value,
          threshold: 10,
          timestamp: now,
        });
      } else if (value < 13) {
        alerts.push({
          id: `kpi-check-warn`,
          severity: "warning",
          title: "Below-Target Check Size",
          message: `${storeName} average check ($${value.toFixed(2)}) is below the $13 target. Consider upsell opportunities.`,
          metric: "Avg Check",
          current: value,
          threshold: 13,
          timestamp: now,
        });
      } else if (value >= 17) {
        alerts.push({
          id: `kpi-check-success`,
          severity: "info",
          title: "Strong Check Average",
          message: `${storeName} average check ($${value.toFixed(2)}) is exceeding the $17 benchmark. Upsell execution is working.`,
          metric: "Avg Check",
          current: value,
          threshold: 17,
          timestamp: now,
        });
      }
    }

    if (label === "Transactions") {
      if (changePercent <= -25) {
        alerts.push({
          id: `kpi-txn-danger`,
          severity: "danger",
          title: "Traffic Drop",
          message: `${storeName} transactions are down ${Math.abs(changePercent).toFixed(1)}% vs prior year. Significant guest loss — investigate marketing and ops.`,
          metric: "Transactions YoY",
          current: changePercent,
          threshold: -25,
          timestamp: now,
        });
      } else if (changePercent <= -12) {
        alerts.push({
          id: `kpi-txn-warn`,
          severity: "warning",
          title: "Guest Traffic Declining",
          message: `${storeName} transactions are down ${Math.abs(changePercent).toFixed(1)}% vs prior year.`,
          metric: "Transactions YoY",
          current: changePercent,
          threshold: -12,
          timestamp: now,
        });
      } else if (changePercent >= 15) {
        alerts.push({
          id: `kpi-txn-info`,
          severity: "info",
          title: "Guest Traffic Up",
          message: `${storeName} transactions are up ${changePercent.toFixed(1)}% vs prior year. Sustained guest growth.`,
          metric: "Transactions YoY",
          current: changePercent,
          threshold: 15,
          timestamp: now,
        });
      }
    }
  }

  return alerts;
}

// ── Zeustimate alerts ─────────────────────────────────────────────────────────
function buildZeusAlerts(zeustimate: ZuestimateSummary[]): AlertItem[] {
  return zeustimate
    .filter((z) => z.variancePct != null)
    .map((z): AlertItem | null => {
      const v = z.variancePct!;
      const abs = Math.abs(v).toFixed(1);
      const direction = v >= 0 ? "above" : "below";
      let severity: AlertItem["severity"];
      let title: string;

      if (v > 20) {
        severity = "success";
        title = "Strong Outperformance";
      } else if (v >= 10) {
        severity = "info";
        title = "Tracking Ahead of Forecast";
      } else if (v >= -10) {
        return null;
      } else if (v >= -20) {
        severity = "warning";
        title = "Tracking Below Forecast";
      } else {
        severity = "danger";
        title = "Significant Underperformance";
      }

      return {
        id: `zeus-${z.storeId}`,
        severity,
        title,
        message: `${z.storeName} AUV is ${abs}% ${direction} SiteZeus prediction. Predicted: $${(z.predictedAuv / 1000).toFixed(0)}K${z.actualAuv != null ? ` · Actual: $${(z.actualAuv / 1000).toFixed(0)}K` : ""}.`,
        metric: "AUV Variance",
        current: v,
        threshold: v >= 0 ? 10 : -10,
        timestamp: z.dataAsOf,
      };
    })
    .filter((a): a is AlertItem => a !== null);
}

// ── Component ─────────────────────────────────────────────────────────────────
const FranchiseeDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<TimeRange>("1M");
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [trafficPeriod, setTrafficPeriod] =
    useState<TrafficPeriod>("avg_weekday");

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // storeList is set exactly once (on first successful load) so the dropdown
  // always shows all stores even when a storeId filter is applied to the KPI fetch.
  const [storeList, setStoreList] = useState<DashboardStore[]>([]);
  const storeListInitialized = useRef(false);

  const [trafficTiles, setTrafficTiles] = useState<TrafficTile[]>([]);
  const [trafficLoading, setTrafficLoading] = useState(false);

  // ── Dashboard fetch ────────────────────────────────────────────────────────
  useEffect(() => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({
      asOf: today(),
      range: timeRange,
      // Always send storeId once initialized; first load has no filter so we
      // get the full store list back to populate the dropdown.
      ...(selectedStoreId != null ? { storeId: String(selectedStoreId) } : {}),
    });
    apiGet<DashboardResponse>(`/api/rusty/franchisee-dashboard?${qs}`)
      .then((d) => {
        setData(d);
        // First successful load: lock in the full store list and pick first store
        if (!storeListInitialized.current && d.stores.length > 0) {
          storeListInitialized.current = true;
          setStoreList(d.stores);
          setSelectedStoreId(d.stores[0].storeId);
        }
      })
      .catch((e: unknown) => {
        console.error("[FranchiseeDashboard]", e);
        setError("Failed to load dashboard data.");
      })
      .finally(() => setLoading(false));
  }, [timeRange, selectedStoreId]);

  // ── Traffic fetch — re-runs when the selected store changes ───────────────
  useEffect(() => {
    const storeId = selectedStoreId;
    if (storeId == null) {
      setTrafficTiles([]);
      return;
    }
    setTrafficLoading(true);
    apiGet<TrafficResponse>(`/api/rusty/franchisee-traffic?storeId=${storeId}`)
      .then((r) => setTrafficTiles(r.tiles))
      .catch(() => setTrafficTiles([]))
      .finally(() => setTrafficLoading(false));
  }, [selectedStoreId]);

  // ── Derived store info ────────────────────────────────────────────────────
  const selectedStore = useMemo(
    () =>
      storeList.find((s) => s.storeId === selectedStoreId) ??
      storeList[0] ??
      null,
    [storeList, selectedStoreId],
  );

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

  // ── Heatmap — client-side normalized per selected period ─────────────────
  const heatmapPoints = useMemo(
    () => tilesToHeatmap(trafficTiles, trafficPeriod),
    [trafficTiles, trafficPeriod],
  );
  const hasTraffic = trafficTiles.length > 0;

  // ── Alerts: KPI thresholds + Zeustimate ──────────────────────────────────
  const alerts = useMemo<AlertItem[]>(() => {
    const name = selectedStore?.storeName ?? "This store";
    const kpiAlerts = data?.kpis ? buildKpiAlerts(data.kpis, name) : [];
    const zeusAlerts = data?.zeustimate ? buildZeusAlerts(data.zeustimate) : [];

    // Severity order: danger → warning → info → success
    const order: Record<AlertItem["severity"], number> = {
      danger: 0,
      warning: 1,
      info: 2,
      success: 3,
    };
    return [...kpiAlerts, ...zeusAlerts].sort(
      (a, b) => order[a.severity] - order[b.severity],
    );
  }, [data?.kpis, data?.zeustimate, selectedStore]);

  // ── Daily trend chart ─────────────────────────────────────────────────────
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

      {/* ── Header ────────────────────────────────────────────────────────── */}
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
          {/* Store selector — always shows the full list captured on first load */}
          {storeList.length > 0 && (
            <Form.Select
              size="sm"
              value={selectedStoreId ?? ""}
              onChange={(e) =>
                setSelectedStoreId(
                  e.target.value ? Number(e.target.value) : null,
                )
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
              {storeList.map((s) => (
                <option key={s.storeId} value={s.storeId}>
                  {s.storeName}
                </option>
              ))}
            </Form.Select>
          )}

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

      {/* ── Error state ───────────────────────────────────────────────────── */}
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

      {/* ── KPI Cards ─────────────────────────────────────────────────────── */}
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

      {/* ── Map + Daily Trend ─────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={5}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between">
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-map-2-line me-2 text-primary" />
                Store Location
                {hasTraffic && (
                  <span
                    className="ms-2"
                    style={{
                      fontSize: "0.68rem",
                      color: "#f59e0b",
                      fontWeight: 400,
                    }}
                  >
                    · INRIX Vehicle Traffic
                  </span>
                )}
              </Card.Title>

              {hasTraffic ? (
                <Form.Select
                  size="sm"
                  value={trafficPeriod}
                  onChange={(e) =>
                    setTrafficPeriod(e.target.value as TrafficPeriod)
                  }
                  style={{
                    background: "#1e1e22",
                    border: "1px solid rgba(255,255,255,0.08)",
                    color: "#cdd5e0",
                    fontSize: "0.72rem",
                    width: "auto",
                    minWidth: 160,
                  }}
                >
                  {(
                    Object.entries(TRAFFIC_PERIOD_LABELS) as [
                      TrafficPeriod,
                      string,
                    ][]
                  ).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Form.Select>
              ) : (
                !hasCoords && (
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
                )
              )}
            </Card.Header>
            <Card.Body
              className="p-0"
              style={{ height: 340, position: "relative" }}
            >
              {trafficLoading && hasCoords && (
                <div
                  style={{
                    position: "absolute",
                    top: 8,
                    right: 8,
                    zIndex: 1000,
                  }}
                >
                  <Spinner animation="border" size="sm" variant="secondary" />
                </div>
              )}
              {hasCoords ? (
                <TrafficMap
                  restaurant={restaurant}
                  heatmapPoints={heatmapPoints}
                  showFoot={false}
                  showVehicle={hasTraffic}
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

      {/* ── Zeustimate Panel ──────────────────────────────────────────────── */}
      {(data?.zeustimate?.length ?? 0) > 0 && (
        <Row className="g-3 mb-4">
          <Col xs={12}>
            <ZuestimatePanelComponent zeustimate={data!.zeustimate} />
          </Col>
        </Row>
      )}

      {/* ── Alerts & Insights ─────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12}>
          <AlertsPanel alerts={alerts} />
        </Col>
      </Row>
    </Fragment>
  );
};

export default FranchiseeDashboard;
