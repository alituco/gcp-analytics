import React, {
  Fragment,
  useState,
  useMemo,
  useCallback,
  useEffect,
} from "react";
import dynamic from "next/dynamic";
import { ButtonGroup, Button, Card, Col, Row, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import FilterBar from "./FilterBar";
import SummaryTile from "./SummaryTile";
import StoreTable from "./StoreTable";

import {
  getStoreGroups,
  calculateKPIs,
  sampleCustomFilters,
} from "../data/placeholderData";
import {
  fetchDunnWeeklySummary,
  fetchDunnWeeklyStores,
  fetchWeeklyChannelMix,
  type DunnWeeklyStore,
  type DunnWeeklyPoint,
  type WeeklyChannelDatum,
} from "../../../lib/api/dunn";
import {
  getRevCenterColor,
  formatRevCenterLabel,
} from "../../dailySales/revCenters";
import type { SalesChannelDatum } from "../../dailySales/types";
import type {
  Store,
  FilterState,
  CustomFilter,
  WeeklyDataPoint,
} from "../types";
import {
  fetchCateringFees,
  type BackendFeeRow,
} from "../../cateringDashboard/api/cateringApi";

// Dynamic imports for chart components to avoid SSR issues
const SalesCashFlowChart = dynamic(() => import("./SalesCashFlowChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body
        className="d-flex justify-content-center align-items-center"
        style={{ height: 320 }}
      >
        <span className="text-muted">Loading cash flow...</span>
      </Card.Body>
    </Card>
  ),
});

const CateringFeeBreakdown = dynamic(
  () => import("../../cateringDashboard/components/CateringFeeBreakdown"),
  {
    ssr: false,
    loading: () => (
      <Card className="custom-card">
        <Card.Body
          className="d-flex justify-content-center align-items-center"
          style={{ height: 220 }}
        >
          <span className="text-muted">Loading fee chart...</span>
        </Card.Body>
      </Card>
    ),
  },
);

const WeeklyTrendChart = dynamic(() => import("./WeeklyTrendChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card h-100">
      <Card.Body
        className="d-flex justify-content-center align-items-center"
        style={{ height: 340 }}
      >
        <span className="text-muted">Loading chart...</span>
      </Card.Body>
    </Card>
  ),
});

const SalesChannelChart = dynamic(
  () => import("../../dailySales/components/SalesChannelChart"),
  {
    ssr: false,
    loading: () => (
      <Card className="custom-card h-100">
        <Card.Body
          className="d-flex justify-content-center align-items-center"
          style={{ height: 340 }}
        >
          <span className="text-muted">Loading chart...</span>
        </Card.Body>
      </Card>
    ),
  },
);

const initialFilters: FilterState = {
  region: "All Regions",
  franchisee: "All Franchisees",
  salesBand: "All Sales Bands",
  geography: "All Geographies",
  store: "All Stores",
  tag: "All Tags",
  customFilterId: null,
};

const WEEK_OPTIONS = [4, 8, 12] as const;
type WeekOption = (typeof WEEK_OPTIONS)[number];

export default function WeeklySalesDashboard() {
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [customFilters, setCustomFilters] =
    useState<CustomFilter[]>(sampleCustomFilters);
  const [weeks, setWeeks] = useState<WeekOption>(12);

  // ── Real data state ──────────────────────────────────────────────────────
  const [liveStores, setLiveStores] = useState<Store[]>([]);
  const [liveChartData, setLiveChartData] = useState<WeeklyDataPoint[]>([]);
  const [channelMixData, setChannelMixData] = useState<WeeklyChannelDatum[]>(
    [],
  );
  const [cateringFees, setCateringFees] = useState<BackendFeeRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        const [storesResp, summaryResp] = await Promise.all([
          fetchDunnWeeklyStores(),
          fetchDunnWeeklySummary(weeks),
        ]);

        // Map backend stores to frontend Store type
        const mapped: Store[] = storesResp.stores.map((s: DunnWeeklyStore) => ({
          storeId: s.storeId,
          storeName: s.storeName,
          type: "franchise" as const,
          franchisee: s.franchisee_name ?? undefined,
          region: s.region || "Unknown",
          salesBand: s.salesBand || "Unknown",
          geography: s.geography || "Unknown",
          state: s.state || "",
          city: s.city || "",
          latitude: s.latitude || 0,
          longitude: s.longitude || 0,
          weeklySales: s.weeklySales,
          salesChangePercent: s.salesChangePercent,
          weeklyTraffic: s.weeklyTraffic,
          trafficChangePercent: s.trafficChangePercent,
          isComp: s.isComp,
          tags: s.tags ?? [],
          weeklyHistory: summaryResp.weeklyData.map((w: DunnWeeklyPoint) => ({
            week: w.week,
            weekLabel: w.weekLabel,
            sales: w.sales,
            grossSales: w.grossSales ?? w.sales,
            tax: w.tax ?? 0,
            traffic: w.traffic,
            salesGrowthPercent: w.salesGrowthPercent,
          })),
        }));
        setLiveStores(mapped);
        setLiveChartData(summaryResp.weeklyData);

        // Fetch channel mix and catering fees in parallel (non-blocking)
        fetchWeeklyChannelMix(weeks)
          .then((r) => setChannelMixData(r.channels))
          .catch((err) => console.error("[WeeklySales] channel mix:", err));
        fetchCateringFees()
          .then((f) => setCateringFees(f))
          .catch((err) => console.error("[WeeklySales] catering fees:", err));
      } catch (err) {
        console.error("[WeeklySales] Failed to load:", err);
      } finally {
        setLoading(false);
      }
    })();
  }, [weeks]);

  // Derive filter options dynamically from loaded stores
  const filterOptions = useMemo(() => {
    const regions = [
      "All Regions",
      ...Array.from(
        new Set(liveStores.map((s) => s.region).filter(Boolean)),
      ).sort(),
    ];
    const salesBands = [
      "All Sales Bands",
      "$0-25K",
      "$25K-50K",
      "$50K-75K",
      "$75K+",
    ];
    const geographies = [
      "All Geographies",
      ...Array.from(
        new Set(liveStores.map((s) => s.state ?? "").filter(Boolean)),
      ).sort(),
    ];
    const franchiseeNames = Array.from(
      new Set(
        liveStores.map((s) => s.franchisee).filter((f): f is string => !!f),
      ),
    ).sort();
    const franchisees = ["All Franchisees", ...franchiseeNames];
    return { regions, franchisees, salesBands, geographies };
  }, [liveStores]);

  const storeOptions = useMemo(
    () => ["All Stores", ...liveStores.map((s) => s.storeName).sort()],
    [liveStores],
  );

  // Derive tag options from all stores that have tags
  const tagOptions = useMemo(() => {
    const allTags = liveStores.flatMap((s) => s.tags ?? []);
    const unique = Array.from(new Set(allTags)).sort();
    return ["All Tags", ...unique];
  }, [liveStores]);

  // Filter stores based on current filter state
  const filteredStores = useMemo(() => {
    let stores = liveStores.length > 0 ? [...liveStores] : [];

    // Apply custom filter if selected
    if (filters.customFilterId) {
      const customFilter = customFilters.find(
        (cf) => cf.id === filters.customFilterId,
      );
      if (customFilter) {
        stores = stores.filter((s) =>
          customFilter.storeIds.includes(s.storeId),
        );
      }
      return stores;
    }

    // Apply standard filters
    if (filters.region !== "All Regions") {
      stores = stores.filter((s) => s.region === filters.region);
    }
    if (filters.franchisee !== "All Franchisees") {
      stores = stores.filter((s) => s.franchisee === filters.franchisee);
    }
    if (filters.salesBand !== "All Sales Bands") {
      stores = stores.filter((s) => s.salesBand === filters.salesBand);
    }
    if (filters.geography !== "All Geographies") {
      stores = stores.filter((s) => s.state === filters.geography);
    }
    if (filters.store && filters.store !== "All Stores") {
      stores = stores.filter((s) => s.storeName === filters.store);
    }
    if (filters.tag && filters.tag !== "All Tags") {
      stores = stores.filter((s) => s.tags?.includes(filters.tag));
    }

    return stores;
  }, [filters, customFilters, liveStores]);

  // Calculate KPIs from filtered stores
  const kpis = useMemo(() => calculateKPIs(filteredStores), [filteredStores]);

  // Get store groups for the table
  const storeGroups = useMemo(
    () => getStoreGroups(filteredStores),
    [filteredStores],
  );

  // Use live chart data from summary endpoint
  const chartData = liveChartData;

  // Map channel mix to SalesChannelDatum for the pie chart
  const channelSlices = useMemo((): SalesChannelDatum[] => {
    if (!channelMixData.length) return [];
    return channelMixData.map((c) => ({
      channel: formatRevCenterLabel(c.revCenterId),
      value: c.pct,
      color: getRevCenterColor(c.revCenterId),
      revCenterId: c.revCenterId,
    }));
  }, [channelMixData]);

  // Handle saving custom filters
  const handleSaveCustomFilter = useCallback(
    (name: string, storeIds: string[]) => {
      const newFilter: CustomFilter = {
        id: `cf${Date.now()}`,
        name,
        storeIds,
        createdAt: new Date().toISOString().split("T")[0],
      };
      setCustomFilters((prev) => [...prev, newFilter]);
      setFilters((prev) => ({ ...prev, customFilterId: newFilter.id }));
    },
    [],
  );

  // Handle deleting custom filters
  const handleDeleteCustomFilter = useCallback((id: string) => {
    setCustomFilters((prev) => prev.filter((cf) => cf.id !== id));
  }, []);

  // Format currency for display
  const formatCurrency = (value: number) => {
    if (value >= 1000000) {
      return `$${(value / 1000000).toFixed(2)}M`;
    }
    return `$${(value / 1000).toFixed(0)}K`;
  };

  // Format number for display
  const formatNumber = (value: number) => {
    return new Intl.NumberFormat("en-US").format(value);
  };

  return (
    <Fragment>
      <Seo title="Weekly Sales Tracker" />

      {/* Header Section */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Weekly Sales Tracker
          </h1>
          <p className="text-muted fs-13 mb-0">
            {loading ? (
              <>
                <Spinner size="sm" animation="border" className="me-2" />
                Loading stores…
              </>
            ) : (
              `${filteredStores.length}-Unit Franchise Dashboard`
            )}
          </p>
        </div>
      </div>

      {/* Filter Bar - Above tiles */}
      <Card className="custom-card mb-4">
        <Card.Body className="py-3">
          <div className="d-flex align-items-center mb-2">
            <span className="text-muted fs-13 fw-medium me-3">Filter by:</span>
          </div>
          <FilterBar
            filters={filters}
            onFiltersChange={setFilters}
            customFilters={customFilters}
            onSaveCustomFilter={handleSaveCustomFilter}
            onDeleteCustomFilter={handleDeleteCustomFilter}
            allStores={liveStores}
            filterOptions={filterOptions}
            storeOptions={storeOptions}
            tagOptions={tagOptions}
          />
        </Card.Body>
      </Card>

      {/* KPI Summary Tiles Row */}
      <Row className="mb-4">
        <Col xl={4} lg={4} className="mb-3 mb-lg-0">
          <SummaryTile
            title="Total Weekly Sales"
            value={formatCurrency(kpis.totalWeeklySales)}
            changePercent={kpis.salesChangePercent}
            changeLabel="vs last year"
            icon={
              <i
                className="ri-money-dollar-circle-line fs-22"
                style={{ color: "#8b5cf6" }}
              ></i>
            }
            iconBgColor="rgba(139, 92, 246, 0.15)"
          />
        </Col>
        <Col xl={4} lg={4} className="mb-3 mb-lg-0">
          <SummaryTile
            title="Total Traffic"
            value={formatNumber(kpis.totalTraffic)}
            changePercent={kpis.trafficChangePercent}
            changeLabel="vs last year"
            icon={
              <i
                className="ri-group-line fs-22"
                style={{ color: "#8b5cf6" }}
              ></i>
            }
            iconBgColor="rgba(139, 92, 246, 0.15)"
          />
        </Col>
        <Col xl={4} lg={4}>
          <SummaryTile
            title="Active Stores"
            value={kpis.activeStores.toString()}
            subtitle={`${kpis.corporateCount} Corporate · ${kpis.franchiseCount} Franchise`}
            icon={
              <i
                className="ri-store-2-line fs-22"
                style={{ color: "#10b981" }}
              ></i>
            }
            iconBgColor="rgba(16, 185, 129, 0.15)"
          />
        </Col>
      </Row>

      {/* Weeks selector — shared control for trend chart + channel mix */}
      <div className="d-flex align-items-center justify-content-end mb-2">
        <span className="text-muted fs-12 me-2">Time range:</span>
        <ButtonGroup size="sm">
          {WEEK_OPTIONS.map((w) => (
            <Button
              key={w}
              variant={weeks === w ? "primary" : "outline-secondary"}
              onClick={() => setWeeks(w)}
              style={{ fontSize: "11px", padding: "2px 10px" }}
            >
              {w}W
            </Button>
          ))}
        </ButtonGroup>
      </div>

      {/* Trend Chart + Channel Mix Row */}
      <Row className="mb-4">
        <Col xl={8} className="mb-4 mb-xl-0">
          <WeeklyTrendChart data={chartData} />
        </Col>
        <Col xl={4}>
          <SalesChannelChart data={channelSlices} title="Channel Mix" />
        </Col>
      </Row>

      {/* Cash Flow Chart */}
      {chartData.length > 0 && (
        <Row className="mb-4">
          <Col xs={12}>
            <SalesCashFlowChart weeklyData={chartData} />
          </Col>
        </Row>
      )}

      {/* EzCater Fee Composition */}
      {cateringFees.length > 0 && (
        <Row className="mb-4">
          <Col xs={12}>
            <CateringFeeBreakdown fees={cateringFees} />
          </Col>
        </Row>
      )}

      {/* Store Table */}
      <Row>
        <Col xs={12}>
          <StoreTable storeGroups={storeGroups} />
        </Col>
      </Row>
    </Fragment>
  );
}
