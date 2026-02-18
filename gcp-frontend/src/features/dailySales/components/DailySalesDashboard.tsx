import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, ButtonGroup, Button, Form } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import KPICard from "./KPICard";
import TimeHorizonGrid from "./TimeHorizonGrid";
import SegmentTable from "./SegmentTable";
import Leaderboard from "./Leaderboard";
import QuartileTable from "./QuartileTable";

import {
  getKpiMetrics,
  getDailyTrendData,
  getTimeHorizonData,
  getSegmentData,
  getTopPerformers,
  getBottomPerformers,
  getQuartileData,
} from "../data/placeholderData";
import type { ViewFilter, DailyDataPoint } from "../types";
import { fetchStores, type Store } from "../../../lib/api/stores";
import { getSelectedBrand } from "../../../lib/auth/brandSelection";

// Helper to filter data by time range
const filterDataByTimeRange = (
  data: DailyDataPoint[],
  range: string,
): DailyDataPoint[] => {
  const now = new Date();
  let daysToShow = 30;

  switch (range) {
    case "1D":
      daysToShow = 1;
      break;
    case "1W":
      daysToShow = 7;
      break;
    case "1M":
      daysToShow = 30;
      break;
    case "3M":
      daysToShow = 90;
      break;
    case "YTD":
      const startOfYear = new Date(now.getFullYear(), 0, 1);
      daysToShow = Math.ceil(
        (now.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24),
      );
      break;
    case "1Y":
      daysToShow = 365;
      break;
    default:
      daysToShow = 30;
  }

  return data.slice(-Math.min(daysToShow, data.length));
};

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

  const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
    /\/+$/,
    "",
  );
  const withBase = (path: string) => (API_BASE ? `${API_BASE}${path}` : path);

  // Load accessible brands for this user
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

        // If user only has one brand, force it (and keep UI simple)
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

  // Load stores whenever brand selection changes
  useEffect(() => {
    const selectedBrand = getSelectedBrand();
    if (!selectedBrand) return;

    // Option 2: only allow user to choose from brands returned by backend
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

  const formattedDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // Get all data based on view filter
  const currentDailyTrendData = useMemo(
    () => getDailyTrendData(viewFilter),
    [viewFilter],
  );

  // Filter chart data based on selected time range
  const filteredChartData = useMemo(
    () => filterDataByTimeRange(currentDailyTrendData, chartTimeRange),
    [currentDailyTrendData, chartTimeRange],
  );

  // Get KPI metrics based on view filter and time range
  const currentKpiMetrics = useMemo(
    () => getKpiMetrics(viewFilter, kpiTimeRange),
    [viewFilter, kpiTimeRange],
  );

  // Get other data based on view filter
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
      <Row className="mb-4">
        {currentKpiMetrics.map((metric, idx) => (
          <Col key={idx} xl={3} lg={6} className="mb-3 mb-xl-0">
            <KPICard metric={metric} />
          </Col>
        ))}
      </Row>

      {/* Main Content Grid */}
      <Row>
        {/* Left Column - Charts & Tables */}
        <Col xl={9}>
          {/* Sales Trend Chart */}
          <Row className="mb-4">
            <Col xs={12}>
              <SalesTrendChart
                data={filteredChartData}
                timeRange={chartTimeRange}
                onTimeRangeChange={setChartTimeRange}
              />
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
