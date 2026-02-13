import React, { Fragment, useState, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import FilterBar from "./FilterBar";
import SummaryTile from "./SummaryTile";
import StoreTable from "./StoreTable";

import {
  allStores,
  getStoreGroups,
  generateWeeklyTrendDataFromStores,
  calculateKPIs,
  sampleCustomFilters,
  filterOptions,
} from "../data/placeholderData";
import type { FilterState, CustomFilter } from "../types";

// Dynamic imports for chart and map components to avoid SSR issues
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

const StoreMap = dynamic(() => import("./StoreMap"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card h-100">
      <Card.Body
        className="d-flex justify-content-center align-items-center"
        style={{ height: 340 }}
      >
        <span className="text-muted">Loading map...</span>
      </Card.Body>
    </Card>
  ),
});

const initialFilters: FilterState = {
  region: "All Regions",
  franchisee: "All Franchisees",
  salesBand: "All Sales Bands",
  geography: "All Geographies",
  customFilterId: null,
};

export default function WeeklySalesDashboard() {
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [customFilters, setCustomFilters] =
    useState<CustomFilter[]>(sampleCustomFilters);

  // Filter stores based on current filter state
  const filteredStores = useMemo(() => {
    let stores = [...allStores];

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
      stores = stores.filter((s) => s.geography === filters.geography);
    }

    return stores;
  }, [filters, customFilters]);

  // Calculate KPIs from filtered stores
  const kpis = useMemo(() => calculateKPIs(filteredStores), [filteredStores]);

  // Get store groups for the table
  const storeGroups = useMemo(
    () => getStoreGroups(filteredStores),
    [filteredStores],
  );

  // Generate chart data from filtered stores
  const chartData = useMemo(
    () => generateWeeklyTrendDataFromStores(filteredStores),
    [filteredStores],
  );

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
            {filteredStores.length}-Unit Franchise Dashboard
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
            allStores={allStores}
            filterOptions={filterOptions}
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
            changeLabel="vs last week"
            industryChangePercent={kpis.salesVsIndustryPercent}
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
            changeLabel="vs last week"
            industryChangePercent={kpis.trafficVsIndustryPercent}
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

      {/* Chart and Map Row */}
      <Row className="mb-4">
        <Col xl={6} className="mb-4 mb-xl-0">
          <WeeklyTrendChart data={chartData} />
        </Col>
        <Col xl={6}>
          <StoreMap stores={filteredStores} />
        </Col>
      </Row>

      {/* Store Table */}
      <Row>
        <Col xs={12}>
          <StoreTable storeGroups={storeGroups} />
        </Col>
      </Row>
    </Fragment>
  );
}
