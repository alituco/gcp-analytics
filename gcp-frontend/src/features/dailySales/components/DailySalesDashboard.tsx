import React, { Fragment, useState, useMemo } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, ButtonGroup, Button } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import KPICard from "./KPICard";
import TimeHorizonGrid from "./TimeHorizonGrid";
import SegmentTable from "./SegmentTable";
import Leaderboard from "./Leaderboard";
import QuartileTable from "./QuartileTable";

import {
  kpiMetrics,
  dailyTrendData,
  timeHorizonData,
  segmentData,
  topPerformers,
  bottomPerformers,
  quartileData,
} from "../data/placeholderData";
import type { ViewFilter, DailyDataPoint } from "../types";

// Helper to filter data by time range
const filterDataByTimeRange = (data: DailyDataPoint[], range: string): DailyDataPoint[] => {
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
      daysToShow = Math.ceil((now.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24));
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
      <Card.Body className="d-flex justify-content-center align-items-center" style={{ height: 400 }}>
        <span className="text-muted">Loading chart...</span>
      </Card.Body>
    </Card>
  ),
});

const SalesChannelChart = dynamic(() => import("./SalesChannelChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body className="d-flex justify-content-center align-items-center" style={{ height: 280 }}>
        <span className="text-muted">Loading chart...</span>
      </Card.Body>
    </Card>
  ),
});

const VIEW_FILTERS: { value: ViewFilter; label: string }[] = [
  { value: "system", label: "System-Wide" },
  { value: "corporate", label: "Corporate-Only" },
  { value: "franchise", label: "Franchise-Only" },
];

export default function DailySalesDashboard() {
  const [selectedDate] = useState<Date>(new Date(Date.now() - 86400000)); // Yesterday
  const [viewFilter, setViewFilter] = useState<ViewFilter>("system");
  const [chartTimeRange, setChartTimeRange] = useState("1M");
  const [leaderboardTimeRange, setLeaderboardTimeRange] = useState("1M");

  const formattedDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // Filter chart data based on selected time range
  const filteredChartData = useMemo(
    () => filterDataByTimeRange(dailyTrendData, chartTimeRange),
    [chartTimeRange]
  );

  return (
    <Fragment>
      <Seo title="Daily Sales Dashboard" />

      {/* Header Section */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Daily Sales Dashboard
          </h1>
          <p className="text-muted fs-13 mb-0">{formattedDate}</p>
        </div>

        <div className="d-flex align-items-center gap-3 flex-wrap">
          {/* View Filter Toggle */}
          <ButtonGroup>
            {VIEW_FILTERS.map((filter) => (
              <Button
                key={filter.value}
                variant={
                  viewFilter === filter.value ? "primary" : "outline-secondary"
                }
                onClick={() => setViewFilter(filter.value)}
                className="px-3"
                size="sm"
              >
                {filter.label}
              </Button>
            ))}
          </ButtonGroup>
        </div>
      </div>

      {/* KPI Cards Row */}
      <Row className="mb-4">
        {kpiMetrics.map((metric, idx) => (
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
            <Col lg={6}>
              <Leaderboard
                topPerformers={topPerformers}
                bottomPerformers={[]}
                timeRange={leaderboardTimeRange}
                onTimeRangeChange={setLeaderboardTimeRange}
              />
            </Col>
            <Col lg={6}>
              <Leaderboard
                topPerformers={[]}
                bottomPerformers={bottomPerformers}
                timeRange={leaderboardTimeRange}
                onTimeRangeChange={setLeaderboardTimeRange}
              />
            </Col>
          </Row>

          {/* Segment Table */}
          <Row className="mb-4">
            <Col xs={12}>
              <SegmentTable data={segmentData} />
            </Col>
          </Row>
        </Col>

        {/* Right Sidebar */}
        <Col xl={3}>
          {/* Time Horizon Grid */}
          <div className="mb-4">
            <TimeHorizonGrid data={timeHorizonData} />
          </div>

          {/* Sales Channel Chart */}
          <div className="mb-4">
            <SalesChannelChart />
          </div>

          {/* Quartile Table */}
          <div className="mb-4">
            <QuartileTable data={quartileData} />
          </div>
        </Col>
      </Row>
    </Fragment>
  );
}
