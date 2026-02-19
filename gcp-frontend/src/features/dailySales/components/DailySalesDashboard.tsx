import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import {
  Card,
  Col,
  Row,
  ButtonGroup,
  Button,
  Form,
  Spinner,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";

import KPICard from "./KPICard";
import TimeHorizonGrid from "./TimeHorizonGrid";
import SegmentTable from "./SegmentTable";
import Leaderboard from "./Leaderboard";
import QuartileTable from "./QuartileTable";

import {
  getTimeHorizonData,
  getSegmentData,
  getTopPerformers,
  getBottomPerformers,
  getQuartileData,
} from "../data/placeholderData";
import type { ViewFilter, DailyDataPoint, KPIMetric } from "../types";
import { fetchStores, type Store } from "../../../lib/api/stores";
import { getSelectedBrand } from "../../../lib/auth/brandSelection";
import { fetchRustyKpis, fetchRustyDailyTrend } from "../../../lib/api/rusty";

// Dynamic imports for chart components to avoid SSR issues
const SalesTrendChart = dynamic(() => import("./SalesTrendChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body
        className="d-flex justify-content-center align-items-center"
        style={{ height: 400 }}
      >
        <span className="text-muted">Loading chart...</span>
      </Card.Body>
    </Card>
  ),
});

const SalesChannelChart = dynamic(() => import("./SalesChannelChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body
        className="d-flex justify-content-center align-items-center"
        style={{ height: 280 }}
      >
        <span className="text-muted">Loading chart...</span>
      </Card.Body>
    </Card>
  ),
});

const VIEW_FILTERS: { value: ViewFilter; label: string }[] = [
  { value: "system", label: "System-Wide" },
  { value: "corporate", label: "Corporate-Only" },
  { value: "franchise", label: "Franchise-Only" },
  { value: "comp", label: "Comp-Only" },
];

/** Convert selected date to YYYY-MM-DD string */
function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export default function DailySalesDashboard() {
  const [selectedDate] = useState<Date>(new Date(Date.now() - 86400000)); // Yesterday
  const [viewFilter, setViewFilter] = useState<ViewFilter>("system");
  const [kpiTimeRange, setKpiTimeRange] = useState("1D");
  const [chartTimeRange, setChartTimeRange] = useState("1M");
  const [leaderboardTimeRange, setLeaderboardTimeRange] = useState("1M");

  // Brand/store filtering state
  const [selectedBrandFilter, setSelectedBrandFilter] = useState<
    "rusty_taco" | "dunn_brothers" | "both"
  >("both");

  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [loadingStores, setLoadingStores] = useState(true);

  const [accessibleBrands, setAccessibleBrands] = useState<string[]>([]);
  const [loadingBrands, setLoadingBrands] = useState(true);

  // ── Live data state (KPIs + Purchase Activity) ──────────────────────────
  const [liveKpis, setLiveKpis] = useState<KPIMetric[]>([]);
  const [loadingKpis, setLoadingKpis] = useState(false);
  const [kpiError, setKpiError] = useState<string | null>(null);

  const [liveTrend, setLiveTrend] = useState<DailyDataPoint[]>([]);
  const [loadingTrend, setLoadingTrend] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);

  // Derive storeIds for the Athena queries.
  // When a specific store is selected → filter to just that store.
  // When "All Stores" is selected → filter to ALL of the user's accessible
  // stores so we never query data the user shouldn't see.
  const selectedStoreIds: number[] | undefined = useMemo(() => {
    if (selectedStores.length > 0) {
      // User picked a specific store from the dropdown
      const ids = selectedStores
        .map((key) => parseInt(key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    }

    // "All Stores" — scope to every store the user has access to
    if (stores.length > 0) {
      const ids = stores
        .filter((s) => s.brand_key === "rusty_taco")
        .map((s) => parseInt(s.store_key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    }

    return undefined; // stores haven't loaded yet
  }, [selectedStores, stores]);

  const asOf = useMemo(() => toYMD(selectedDate), [selectedDate]);

  // ── Load accessible brands ──────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        setLoadingBrands(true);
        const res = await fetch(withBase("/api/auth/brands"), {
          credentials: "include",
        });
        if (!res.ok)
          throw new Error(`Failed to fetch brands: ${res.statusText}`);
        const data = await res.json();
        const brands = Array.isArray(data?.brands) ? data.brands : [];
        setAccessibleBrands(brands);

        if (brands.length === 1) {
          setSelectedBrandFilter(brands[0] as any);
        }
      } catch (err) {
        console.error("Failed to load accessible brands:", err);
        setAccessibleBrands([]);
      } finally {
        setLoadingBrands(false);
      }
    })();
  }, []);

  // ── Load stores whenever brand selection changes ────────────────────────
  useEffect(() => {
    const selectedBrand = getSelectedBrand();
    if (!selectedBrand) return;

    const effectiveBrandKeys =
      selectedBrandFilter === "both"
        ? accessibleBrands
        : [selectedBrandFilter].filter((b) => accessibleBrands.includes(b));

    if (effectiveBrandKeys.length === 0) {
      setStores([]);
      setSelectedStores([]);
      setLoadingStores(false);
      return;
    }

    (async () => {
      try {
        setLoadingStores(true);
        const storesList = await fetchStores(effectiveBrandKeys);
        setStores(storesList);
        setSelectedStores([]);
      } catch (err) {
        console.error("Failed to load stores:", err);
      } finally {
        setLoadingStores(false);
      }
    })();
  }, [selectedBrandFilter, accessibleBrands]);

  // ── Fetch KPIs from backend ─────────────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (loadingStores || !selectedStoreIds) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingKpis(true);
        setKpiError(null);
        const resp = await fetchRustyKpis({
          asOf,
          range: kpiTimeRange,
          storeIds: selectedStoreIds,
        });
        if (!cancelled) setLiveKpis(resp.kpis);
      } catch (err: any) {
        console.error("[KPI fetch]", err);
        if (!cancelled) setKpiError(err.message ?? "Failed to load KPIs");
      } finally {
        if (!cancelled) setLoadingKpis(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, kpiTimeRange, selectedStoreIds, loadingStores]);

  // ── Fetch daily trend from backend ──────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (loadingStores || !selectedStoreIds) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingTrend(true);
        setTrendError(null);
        const resp = await fetchRustyDailyTrend({
          asOf,
          range: chartTimeRange,
          storeIds: selectedStoreIds,
        });
        if (!cancelled) setLiveTrend(resp.dailyTrend);
      } catch (err: any) {
        console.error("[Trend fetch]", err);
        if (!cancelled) setTrendError(err.message ?? "Failed to load trend");
      } finally {
        if (!cancelled) setLoadingTrend(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, chartTimeRange, selectedStoreIds, loadingStores]);

  const formattedDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // ── Placeholder data for widgets not yet wired to backend ───────────────
  const currentTimeHorizonData = useMemo(
    () => getTimeHorizonData(viewFilter),
    [viewFilter],
  );
  const currentSegmentData = useMemo(
    () => getSegmentData(viewFilter),
    [viewFilter],
  );
  const currentTopPerformers = useMemo(
    () => getTopPerformers(viewFilter),
    [viewFilter],
  );
  const currentBottomPerformers = useMemo(
    () => getBottomPerformers(viewFilter),
    [viewFilter],
  );
  const currentQuartileData = useMemo(
    () => getQuartileData(viewFilter),
    [viewFilter],
  );

  const KPI_TIME_RANGES = ["1D", "1W", "1M", "3M"];

  return (
    <Fragment>
      <Seo title="Main Dashboard" />

      {/* Header Section */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Main Dashboard</h1>
          <p className="text-muted fs-13 mb-0">{formattedDate}</p>
        </div>

        <div className="d-flex align-items-center gap-3 flex-wrap">
          {/* View Filter Dropdown */}
          <Form.Select
            size="sm"
            value={viewFilter}
            onChange={(e) => setViewFilter(e.target.value as ViewFilter)}
            style={{ width: "160px" }}
          >
            {VIEW_FILTERS.map((filter) => (
              <option key={filter.value} value={filter.value}>
                {filter.label}
              </option>
            ))}
          </Form.Select>

          {/* Restaurant (Brand) Dropdown - show only if user has >1 accessible brand */}
          {loadingBrands ? null : accessibleBrands.length > 1 ? (
            <Form.Select
              size="sm"
              value={selectedBrandFilter}
              onChange={(e) =>
                setSelectedBrandFilter(
                  e.target.value as "rusty_taco" | "dunn_brothers" | "both",
                )
              }
              style={{ width: "200px" }}
            >
              <option value="both">Both Restaurants</option>
              {accessibleBrands.includes("rusty_taco") && (
                <option value="rusty_taco">Rusty Taco</option>
              )}
              {accessibleBrands.includes("dunn_brothers") && (
                <option value="dunn_brothers">Dunn Brothers</option>
              )}
            </Form.Select>
          ) : null}

          {/* Store Dropdown */}
          <Form.Select
            size="sm"
            value={selectedStores.length === 1 ? selectedStores[0] : ""}
            onChange={(e) => {
              const value = e.target.value;
              if (value === "") {
                setSelectedStores([]);
              } else {
                setSelectedStores([value]);
              }
            }}
            style={{ width: "280px" }}
            disabled={loadingStores || stores.length === 0}
          >
            <option value="">
              {loadingStores ? "Loading..." : "All Stores"}
            </option>
            {stores.map((store) => (
              <option
                key={`${store.brand_key}:${store.id}`}
                value={store.store_key}
              >
                {store.display_name} ({store.store_key})
              </option>
            ))}
          </Form.Select>
        </div>
      </div>

      {/* KPI Cards Row */}
      <div className="d-flex justify-content-between align-items-center mb-3">
        <span className="fw-semibold fs-14">Key Metrics</span>
        <ButtonGroup size="sm">
          {KPI_TIME_RANGES.map((range) => (
            <Button
              key={range}
              variant={kpiTimeRange === range ? "primary" : "outline-secondary"}
              onClick={() => setKpiTimeRange(range)}
              className="px-2 py-1"
              style={{ fontSize: "10px" }}
            >
              {range}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      {/* KPI Cards — live from backend */}
      {kpiError ? (
        <div className="alert alert-danger mb-4" role="alert">
          <i className="ri-error-warning-line me-2"></i>
          Failed to load KPIs: {kpiError}
        </div>
      ) : loadingKpis && liveKpis.length === 0 ? (
        <Row className="mb-4">
          {[0, 1, 2, 3].map((i) => (
            <Col key={i} xl={3} lg={6} className="mb-3 mb-xl-0">
              <Card className="custom-card kpi-card">
                <Card.Body
                  className="p-4 d-flex justify-content-center align-items-center"
                  style={{ minHeight: 120 }}
                >
                  <Spinner
                    animation="border"
                    size="sm"
                    className="text-muted"
                  />
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      ) : (
        <Row className="mb-4">
          {liveKpis.map((metric, idx) => (
            <Col key={idx} xl={3} lg={6} className="mb-3 mb-xl-0">
              <KPICard metric={metric} />
            </Col>
          ))}
        </Row>
      )}

      {/* Main Content Grid */}
      <Row>
        {/* Left Column - Charts & Tables */}
        <Col xl={9}>
          {/* Sales Trend Chart — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {trendError ? (
                <Card className="custom-card">
                  <Card.Body>
                    <div className="alert alert-danger mb-0" role="alert">
                      <i className="ri-error-warning-line me-2"></i>
                      Failed to load trend: {trendError}
                    </div>
                  </Card.Body>
                </Card>
              ) : loadingTrend && liveTrend.length === 0 ? (
                <Card className="custom-card">
                  <Card.Header className="d-flex justify-content-between align-items-center">
                    <Card.Title className="mb-0">Purchase Activity</Card.Title>
                  </Card.Header>
                  <Card.Body
                    className="d-flex justify-content-center align-items-center"
                    style={{ height: 350 }}
                  >
                    <Spinner animation="border" className="text-muted" />
                  </Card.Body>
                </Card>
              ) : (
                <SalesTrendChart
                  data={liveTrend}
                  timeRange={chartTimeRange}
                  onTimeRangeChange={setChartTimeRange}
                />
              )}
            </Col>
          </Row>

          {/* Leaderboards Row */}
          <Row className="mb-4">
            <Col xs={12}>
              <Leaderboard
                topPerformers={currentTopPerformers}
                bottomPerformers={currentBottomPerformers}
                timeRange={leaderboardTimeRange}
                onTimeRangeChange={setLeaderboardTimeRange}
              />
            </Col>
          </Row>

          {/* Segment Table */}
          <Row className="mb-4">
            <Col xs={12}>
              <SegmentTable data={currentSegmentData} />
            </Col>
          </Row>
        </Col>

        {/* Right Sidebar */}
        <Col xl={3}>
          {/* Time Horizon Grid */}
          <div className="mb-4">
            <TimeHorizonGrid data={currentTimeHorizonData} />
          </div>

          {/* Sales Channel Chart */}
          <div className="mb-4">
            <SalesChannelChart />
          </div>

          {/* Quartile Table */}
          <div className="mb-4">
            <QuartileTable data={currentQuartileData} />
          </div>
        </Col>
      </Row>
    </Fragment>
  );
}
