import type { ExistingSalesProps } from "@/src/features/mooyahSales/createSalesPage";
import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import {
  ButtonGroup,
  Button,
  Card,
  Col,
  Form,
  Placeholder,
  Row,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import FilterBar from "./FilterBar";
import SummaryTile from "./SummaryTile";
import StoreTable from "./StoreTable";

import { getStoreGroups, calculateKPIs } from "../data/placeholderData";
import {
  fetchWeeklyStores,
  fetchWeeklyVisuals,
  type WeeklyStore,
  type WeeklyPoint,
  type WeeklyChannelDatum,
} from "../api/weeklySalesApi";
import {
  getRevCenterColor,
  formatRevCenterLabel,
} from "../../dailySales/revCenters";
import {
  DUNN_REV_CENTER_HIERARCHY,
  MOOYAH_REV_CENTER_HIERARCHY,
  getHierarchyLabel,
  getHierarchyLeafColor,
} from "../../dailySales/data/revCenterHierarchy";
import type { SalesChannelDatum } from "../../dailySales/types";
import type { Store, FilterState, WeeklyDataPoint } from "../types";
import { normalizeStoreState } from "../stateNames";
import {
  fetchCateringFees,
  type BackendFeeRow,
} from "../../cateringDashboard/api/cateringApi";
import {
  analyticsBrandLabel,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";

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

const ALL_REGIONS = "All Regions";
const ALL_FRANCHISEES = "All Franchisees";
const ALL_SALES_QUARTILES = "All Sales Quartiles";
const ALL_STORES = "All Stores";
const ALL_TAGS = "All Tags";

const SALES_QUARTILES = [
  "Q1 - Top 25% LY Sales",
  "Q2 - 50-75% LY Sales",
  "Q3 - 25-50% LY Sales",
  "Q4 - Bottom 25% LY Sales",
] as const;

const initialFilters: FilterState = {
  region: ALL_REGIONS,
  franchisee: ALL_FRANCHISEES,
  salesBand: ALL_SALES_QUARTILES,
  store: ALL_STORES,
  tag: ALL_TAGS,
  customFilterId: null,
};

const WEEK_OPTIONS = [4, 8, 12] as const;
type WeekOption = (typeof WEEK_OPTIONS)[number];
const DEFAULT_WEEKS: WeekOption = 12;

function SummaryTileSkeleton() {
  return (
    <Card className="custom-card h-100">
      <Card.Body className="p-4">
        <Placeholder animation="glow" as="div" className="mb-2">
          <Placeholder xs={4} />
        </Placeholder>
        <Placeholder animation="glow" as="div" className="mb-3">
          <Placeholder xs={6} />
        </Placeholder>
        <Placeholder animation="glow" as="div">
          <Placeholder xs={8} />
        </Placeholder>
      </Card.Body>
    </Card>
  );
}

function PanelSkeleton({ height }: { height: number }) {
  return (
    <Card className="custom-card h-100">
      <Card.Body style={{ height }}>
        <Placeholder animation="glow" as="div" className="h-100">
          <Placeholder
            xs={12}
            className="h-100 d-block rounded"
            style={{ opacity: 0.15 }}
          />
        </Placeholder>
      </Card.Body>
    </Card>
  );
}

function mapWeeklyPoint(w: WeeklyPoint): WeeklyDataPoint {
  return {
    week: w.week,
    weekLabel: w.weekLabel,
    sales: w.sales,
    grossSales: w.grossSales ?? w.sales,
    tax: w.tax === undefined ? 0 : w.tax,
    traffic: w.traffic,
    salesGrowthPercent: w.salesGrowthPercent,
  };
}

function storeFranchisees(store: Store): string[] {
  return store.plumFranchisees ?? (store.franchisee ? [store.franchisee] : []);
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean))).sort();
}

function estimateLastYearWeeklySales(store: Store): number {
  if (typeof store.lastYearWeeklySales === "number") {
    return store.lastYearWeeklySales;
  }

  const divisor = 1 + store.salesChangePercent / 100;
  if (store.salesChangePercent === 100) return 0;
  if (!Number.isFinite(divisor) || Math.abs(divisor) < 0.01) {
    return store.weeklySales;
  }
  return store.weeklySales / divisor;
}

function applyLastYearSalesQuartiles(stores: Store[]): Store[] {
  if (stores.length === 0) return stores;

  const ranked = stores
    .map((store, index) => ({
      index,
      lastYearSales: estimateLastYearWeeklySales(store),
    }))
    .filter(
      (row) =>
        stores[row.index].reported === undefined ||
        stores[row.index].lastYearWeeklySales !== undefined,
    )
    .sort((a, b) => b.lastYearSales - a.lastYearSales);

  const quartileByIndex = new Map<number, string>();
  ranked.forEach((row, rank) => {
    const quartileIndex = Math.min(
      SALES_QUARTILES.length - 1,
      Math.floor((rank * SALES_QUARTILES.length) / ranked.length),
    );
    quartileByIndex.set(row.index, SALES_QUARTILES[quartileIndex]);
  });

  return stores.map((store, index) => ({
    ...store,
    salesBand: quartileByIndex.get(index) ?? SALES_QUARTILES[3],
  }));
}

export default function WeeklySalesDashboard({
  brand: selectedBrandKey,
  brands,
  onBrandChange,
}: ExistingSalesProps) {
  const [loadedStoresBrand, setLoadedStoresBrand] =
    useState<AnalyticsBrand | null>(null);
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [weeks, setWeeks] = useState<WeekOption>(DEFAULT_WEEKS);

  // ── Real data state ──────────────────────────────────────────────────────
  const [liveStores, setLiveStores] = useState<Store[]>([]);
  const [liveChartData, setLiveChartData] = useState<WeeklyDataPoint[]>([]);
  const [channelMixData, setChannelMixData] = useState<WeeklyChannelDatum[]>(
    [],
  );
  const [missingChannelMixDays, setMissingChannelMixDays] = useState(0);
  const [cateringFees, setCateringFees] = useState<BackendFeeRow[]>([]);
  const [weeklyAsOf, setWeeklyAsOf] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [loadingScopedVisuals, setLoadingScopedVisuals] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const isMooyah = selectedBrandKey === "mooyah";

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoading(true);
        setLoadingScopedVisuals(true);
        setLoadedStoresBrand(null);
        setWeeklyAsOf("");
        setLoadError(null);
        setFilters(initialFilters);
        setLiveStores([]);
        setLiveChartData([]);
        setChannelMixData([]);
        setMissingChannelMixDays(0);
        setCateringFees([]);
        const storesResp = await fetchWeeklyStores(
          selectedBrandKey,
          undefined,
          undefined,
          controller.signal,
        );
        if (cancelled) return;

        // Map backend stores to frontend Store type
        const mapped: Store[] = storesResp.stores.map((s: WeeklyStore) => {
          const region = normalizeStoreState(
            s.storeName,
            s.region || "Unknown",
          );
          const state = normalizeStoreState(s.storeName, s.state || "");

          return {
            reported: s.reported,
            storeId: s.storeId,
            storeName: s.storeName,
            type: s.type ?? "franchise",
            franchisee: s.franchisee_name ?? undefined,
            plumFranchisees: s.plumFranchisees,
            region,
            salesBand: s.salesBand || "Unknown",
            geography: s.geography || "Unknown",
            state,
            city: s.city || "",
            latitude: s.latitude || 0,
            longitude: s.longitude || 0,
            weeklySales: s.weeklySales,
            lastYearWeeklySales: s.lastYearWeeklySales,
            lastYearWeeklyTraffic: s.lastYearWeeklyTraffic,
            yesterdaySales: s.yesterdaySales ?? 0,
            salesChangePercent: s.salesChangePercent,
            weeklyTraffic: s.weeklyTraffic,
            yesterdayTraffic: s.yesterdayTraffic ?? 0,
            trafficChangePercent: s.trafficChangePercent,
            isComp: s.isComp,
            tags: s.tags ?? [],
            weeklyHistory: (s.weeklyHistory ?? []).map(mapWeeklyPoint),
          };
        });
        setLiveStores(applyLastYearSalesQuartiles(mapped));
        setWeeklyAsOf(storesResp.weekEnd);
        setLoadedStoresBrand(selectedBrandKey);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("[WeeklySales] Failed to load:", err);
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load weekly sales",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedBrandKey]);

  // Derive filter options dynamically from loaded stores
  const filterOptions = useMemo(() => {
    const storesInRegion =
      filters.region === ALL_REGIONS
        ? liveStores
        : liveStores.filter((s) => s.region === filters.region);

    const storesInRegionAndFranchisee =
      filters.franchisee === ALL_FRANCHISEES
        ? storesInRegion
        : storesInRegion.filter((s) =>
            storeFranchisees(s).includes(filters.franchisee),
          );

    const availableSalesQuartiles = SALES_QUARTILES.filter((quartile) =>
      storesInRegionAndFranchisee.some((s) => s.salesBand === quartile),
    );

    return {
      regions: [ALL_REGIONS, ...uniqueSorted(liveStores.map((s) => s.region))],
      franchisees: [
        ALL_FRANCHISEES,
        ...uniqueSorted(storesInRegion.flatMap(storeFranchisees)),
      ],
      salesBands: [ALL_SALES_QUARTILES, ...availableSalesQuartiles],
    };
  }, [filters.franchisee, filters.region, liveStores]);

  const storeOptions = useMemo(() => {
    let stores = liveStores;

    if (filters.region !== ALL_REGIONS) {
      stores = stores.filter((s) => s.region === filters.region);
    }
    if (filters.franchisee !== ALL_FRANCHISEES) {
      stores = stores.filter((s) =>
        storeFranchisees(s).includes(filters.franchisee),
      );
    }
    if (filters.salesBand !== ALL_SALES_QUARTILES) {
      stores = stores.filter((s) => s.salesBand === filters.salesBand);
    }
    if (filters.tag && filters.tag !== ALL_TAGS) {
      stores = stores.filter((s) => s.tags?.includes(filters.tag));
    }

    return [ALL_STORES, ...uniqueSorted(stores.map((s) => s.storeName))];
  }, [
    filters.franchisee,
    filters.region,
    filters.salesBand,
    filters.tag,
    liveStores,
  ]);

  // Derive tag options from all stores that have tags
  const tagOptions = useMemo(() => {
    const allTags = liveStores.flatMap((s) => s.tags ?? []);
    const unique = Array.from(new Set(allTags)).sort();
    return [ALL_TAGS, ...unique];
  }, [liveStores]);

  useEffect(() => {
    setFilters((current) => {
      const next = { ...current };
      let changed = false;

      if (!filterOptions.regions.includes(next.region)) {
        next.region = ALL_REGIONS;
        changed = true;
      }
      if (!filterOptions.franchisees.includes(next.franchisee)) {
        next.franchisee = ALL_FRANCHISEES;
        changed = true;
      }
      if (!filterOptions.salesBands.includes(next.salesBand)) {
        next.salesBand = ALL_SALES_QUARTILES;
        changed = true;
      }
      if (!storeOptions.includes(next.store)) {
        next.store = ALL_STORES;
        changed = true;
      }
      if (!tagOptions.includes(next.tag)) {
        next.tag = ALL_TAGS;
        changed = true;
      }

      return changed ? next : current;
    });
  }, [filterOptions, storeOptions, tagOptions]);

  // Filter stores based on current filter state
  const filteredStores = useMemo(() => {
    let stores = liveStores.length > 0 ? [...liveStores] : [];

    // Apply standard filters
    if (filters.region !== ALL_REGIONS) {
      stores = stores.filter((s) => s.region === filters.region);
    }
    if (filters.franchisee !== ALL_FRANCHISEES) {
      stores = stores.filter((s) =>
        storeFranchisees(s).includes(filters.franchisee),
      );
    }
    if (filters.salesBand !== ALL_SALES_QUARTILES) {
      stores = stores.filter((s) => s.salesBand === filters.salesBand);
    }
    if (filters.store && filters.store !== ALL_STORES) {
      stores = stores.filter((s) => s.storeName === filters.store);
    }
    if (filters.tag && filters.tag !== ALL_TAGS) {
      stores = stores.filter((s) => s.tags?.includes(filters.tag));
    }

    return stores;
  }, [filters, liveStores]);

  // Calculate KPIs from filtered stores
  const kpis = useMemo(
    () => calculateKPIs(filteredStores, isMooyah),
    [filteredStores, isMooyah],
  );
  const changeLabel = isMooyah
    ? `vs LY · ${kpis.matchedCompStores} matched comp ${kpis.matchedCompStores === 1 ? "store" : "stores"}`
    : "vs last year";

  // Get store groups for the table
  const storeGroups = useMemo(
    () => getStoreGroups(filteredStores, isMooyah),
    [filteredStores, isMooyah],
  );

  // Store scope for visuals and fee composition (current filtered set)
  const filteredStoreIds = useMemo(
    () =>
      Array.from(
        new Set(
          filteredStores
            .map((s) => Number.parseInt(s.storeId, 10))
            .filter((n) => Number.isFinite(n) && n > 0),
        ),
      ),
    [filteredStores],
  );

  useEffect(() => {
    if (
      loading ||
      !weeklyAsOf ||
      !selectedBrandKey ||
      loadedStoresBrand !== selectedBrandKey
    )
      return;

    if (filteredStoreIds.length === 0) {
      setLiveChartData([]);
      setChannelMixData([]);
      setMissingChannelMixDays(0);
      setLoadingScopedVisuals(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoadingScopedVisuals(true);

    fetchWeeklyVisuals(
      selectedBrandKey,
      weeks,
      weeklyAsOf,
      filteredStoreIds,
      controller.signal,
    )
      .then(({ summary, channelMix }) => {
        if (cancelled) return;
        setLiveChartData(summary.weeklyData.map(mapWeeklyPoint));
        setChannelMixData(channelMix.channels);
        setMissingChannelMixDays(channelMix.missingStoreDays ?? 0);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[WeeklySales] scoped visuals:", err);
        setLiveChartData([]);
        setChannelMixData([]);
        setMissingChannelMixDays(0);
      })
      .finally(() => {
        if (!cancelled) setLoadingScopedVisuals(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    filteredStoreIds,
    loading,
    selectedBrandKey,
    loadedStoresBrand,
    weeklyAsOf,
    weeks,
  ]);

  // Use live chart data from the summary endpoint scoped to the current filters
  const chartData = liveChartData;

  const channelHierarchy = isMooyah
    ? MOOYAH_REV_CENTER_HIERARCHY
    : selectedBrandKey === "dunn_brothers"
      ? DUNN_REV_CENTER_HIERARCHY
      : undefined;

  // Map channel mix to SalesChannelDatum for the pie chart
  const channelSlices = useMemo((): SalesChannelDatum[] => {
    if (!channelMixData.length) return [];
    return channelMixData.map((c) => ({
      channel: channelHierarchy
        ? getHierarchyLabel(channelHierarchy, c.revCenterId)
        : formatRevCenterLabel(c.revCenterId),
      value: c.pct,
      color: channelHierarchy
        ? getHierarchyLeafColor(channelHierarchy, c.revCenterId)
        : getRevCenterColor(c.revCenterId),
      revCenterId: c.revCenterId,
    }));
  }, [channelMixData, channelHierarchy]);

  const feeScopeLabel =
    filteredStoreIds.length === 1 ? "this store" : "selected stores";

  // Keep fee composition scoped to the current weekly filters
  useEffect(() => {
    if (
      loading ||
      loadedStoresBrand !== selectedBrandKey ||
      !weeklyAsOf ||
      selectedBrandKey !== "rusty_taco"
    ) {
      setCateringFees([]);
      return;
    }
    if (filteredStoreIds.length === 0) {
      setCateringFees([]);
      return;
    }

    const controller = new AbortController();
    fetchCateringFees({
      storeIds: filteredStoreIds,
      asOf: weeklyAsOf,
      signal: controller.signal,
    })
      .then((f) => {
        if (!controller.signal.aborted) setCateringFees(f);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.error("[WeeklySales] catering fees:", err);
        setCateringFees([]);
      });
    return () => controller.abort();
  }, [
    filteredStoreIds,
    loading,
    selectedBrandKey,
    loadedStoresBrand,
    weeklyAsOf,
  ]);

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
              <Placeholder animation="glow">
                <Placeholder xs={5} />
              </Placeholder>
            ) : (
              `${filteredStores.length}-Unit Franchise Dashboard`
            )}
          </p>
        </div>
        {brands.length > 1 ? (
          <Form.Select
            aria-label="Brand"
            value={selectedBrandKey ?? ""}
            onChange={(event) => {
              const next = event.target.value as AnalyticsBrand;
              if (!brands.includes(next)) return;
              onBrandChange(next);
            }}
            style={{ width: 200 }}
          >
            {brands.map((brand) => (
              <option key={brand} value={brand}>
                {analyticsBrandLabel(brand)}
              </option>
            ))}
          </Form.Select>
        ) : null}
      </div>

      {loadError ? (
        <div className="alert alert-danger py-2" role="alert">
          {loadError}
        </div>
      ) : null}

      {/* Filter Bar - Above tiles */}
      <Card className="custom-card mb-4">
        <Card.Body className="py-3">
          <div className="d-flex align-items-center mb-2">
            <span className="text-muted fs-13 fw-medium me-3">Filter by:</span>
          </div>
          <FilterBar
            filters={filters}
            onFiltersChange={setFilters}
            filterOptions={filterOptions}
            storeOptions={storeOptions}
            tagOptions={tagOptions}
          />
        </Card.Body>
      </Card>

      {/* KPI Summary Tiles Row */}
      <Row className="mb-4">
        <Col xl={4} lg={4} className="mb-3 mb-lg-0">
          {loading ? (
            <SummaryTileSkeleton />
          ) : (
            <SummaryTile
              title="Total Weekly Sales"
              value={formatCurrency(kpis.totalWeeklySales)}
              changePercent={kpis.salesChangePercent}
              changeLabel={changeLabel}
              subtitle={
                isMooyah && !Number.isFinite(kpis.salesChangePercent)
                  ? "Comp comparison unavailable"
                  : undefined
              }
              icon={
                <i
                  className="ri-money-dollar-circle-line fs-22"
                  style={{ color: "#8b5cf6" }}
                ></i>
              }
              iconBgColor="rgba(139, 92, 246, 0.15)"
            />
          )}
        </Col>
        <Col xl={4} lg={4} className="mb-3 mb-lg-0">
          {loading ? (
            <SummaryTileSkeleton />
          ) : (
            <SummaryTile
              title="Total Traffic"
              value={formatNumber(kpis.totalTraffic)}
              changePercent={kpis.trafficChangePercent}
              changeLabel={changeLabel}
              subtitle={
                isMooyah && !Number.isFinite(kpis.trafficChangePercent)
                  ? "Comp comparison unavailable"
                  : undefined
              }
              icon={
                <i
                  className="ri-group-line fs-22"
                  style={{ color: "#8b5cf6" }}
                ></i>
              }
              iconBgColor="rgba(139, 92, 246, 0.15)"
            />
          )}
        </Col>
        <Col xl={4} lg={4}>
          {loading ? (
            <SummaryTileSkeleton />
          ) : (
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
          )}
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
              disabled={loading}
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
          {loading ? (
            <PanelSkeleton height={340} />
          ) : (
            <WeeklyTrendChart data={chartData} loading={loadingScopedVisuals} />
          )}
        </Col>
        <Col xl={4}>
          {loading ? (
            <PanelSkeleton height={340} />
          ) : (
            <SalesChannelChart
              data={channelSlices}
              title="Channel Mix"
              loading={loadingScopedVisuals}
              hierarchy={channelHierarchy}
              emptyMessage={
                isMooyah
                  ? "No Plum revenue-center reports for these filters."
                  : undefined
              }
              coverageNote={
                isMooyah && missingChannelMixDays > 0 && !loadingScopedVisuals
                  ? `${missingChannelMixDays} store-days missing a Plum breakdown`
                  : undefined
              }
            />
          )}
        </Col>
      </Row>

      {/* Cash Flow Chart */}
      {!loading && chartData.length > 0 && (
        <Row className="mb-4">
          <Col xs={12}>
            <SalesCashFlowChart weeklyData={chartData} />
          </Col>
        </Row>
      )}

      {/* EzCater Fee Composition */}
      {!loading &&
        selectedBrandKey === "rusty_taco" &&
        cateringFees.length > 0 && (
          <Row className="mb-4">
            <Col xs={12}>
              <CateringFeeBreakdown
                fees={cateringFees}
                scopeLabel={feeScopeLabel}
              />
            </Col>
          </Row>
        )}

      {/* Store Table */}
      <Row>
        <Col xs={12}>
          {loading ? (
            <PanelSkeleton height={380} />
          ) : (
            <StoreTable
              storeGroups={storeGroups}
              brandKey={selectedBrandKey ?? "rusty_taco"}
            />
          )}
        </Col>
      </Row>
    </Fragment>
  );
}
