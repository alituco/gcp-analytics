import React, { Fragment, useMemo, useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, Badge, Button } from "react-bootstrap";
import Link from "next/link";
import Seo from "@/shared/layouts-components/seo/seo";
import type { Store, WeeklyDataPoint } from "../types";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import { normalizeStoreState } from "../stateNames";
import {
  fetchCateringFees,
  type BackendFeeRow,
  type CateringDeliveryPin,
} from "@/src/features/cateringDashboard/api/cateringApi";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

const WeatherWidget = dynamic(
  () => import("@/src/features/weather/WeatherWidget"),
  { ssr: false },
);

const CateringFeeBreakdown = dynamic(
  () =>
    import("@/src/features/cateringDashboard/components/CateringFeeBreakdown"),
  { ssr: false },
);

const SalesCashFlowChart = dynamic(() => import("./SalesCashFlowChart"), {
  ssr: false,
});

const StoreDeliveryMap = dynamic(() => import("./StoreDeliveryMapInner"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex justify-content-center align-items-center"
      style={{ height: 320, background: "#1a1a1f", borderRadius: 8 }}
    >
      <span className="text-muted" style={{ fontSize: "0.8rem" }}>
        Loading map…
      </span>
    </div>
  ),
});

interface StoreDashboardProps {
  store: Store;
  brandKey?: AnalyticsBrand;
  /** Geocoded catering delivery pins for this store's trade area */
  deliveries?: CateringDeliveryPin[];
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function ChangeIndicator({
  value,
  size = "normal",
}: {
  value: number;
  size?: "normal" | "large";
}) {
  if (!Number.isFinite(value)) return <span>—</span>;
  const isPositive = value >= 0;
  const fontSize = size === "large" ? "fs-16" : "fs-14";
  return (
    <span
      className={`d-inline-flex align-items-center ${
        isPositive ? "text-success" : "text-danger"
      }`}
    >
      <i
        className={`ri-arrow-${isPositive ? "up" : "down"}-s-line ${fontSize} me-1`}
      ></i>
      <span className="fw-medium">
        {isPositive ? "+" : ""}
        {value.toFixed(1)}%
      </span>
    </span>
  );
}

function KPITile({
  title,
  value,
  changePercent,
  changeLabel,
  icon,
  iconColor,
}: {
  title: string;
  value: string;
  changePercent: number;
  changeLabel: string;
  icon: string;
  iconColor: string;
}) {
  return (
    <Card className="custom-card h-100">
      <Card.Body className="p-4">
        <div className="d-flex justify-content-between align-items-start">
          <div>
            <span className="text-muted fs-13 d-block mb-2">{title}</span>
            <h3 className="fw-semibold mb-2">{value}</h3>
            <div className="d-flex align-items-center gap-2">
              <ChangeIndicator value={changePercent} />
              <span className="text-muted fs-12">{changeLabel}</span>
            </div>
          </div>
          <div
            className="d-flex align-items-center justify-content-center rounded-circle"
            style={{
              width: "48px",
              height: "48px",
              backgroundColor: `${iconColor}20`,
              flexShrink: 0,
            }}
          >
            <i className={`${icon} fs-22`} style={{ color: iconColor }}></i>
          </div>
        </div>
      </Card.Body>
    </Card>
  );
}

export default function StoreDashboard({
  store,
  brandKey = "rusty_taco",
  deliveries = [],
}: StoreDashboardProps) {
  const displayRegion = normalizeStoreState(store.storeName, store.region);

  // Catering fee breakdown
  const [fees, setFees] = useState<BackendFeeRow[]>([]);
  useEffect(() => {
    if (brandKey !== "rusty_taco") {
      setFees([]);
      return;
    }
    fetchCateringFees()
      .then((f) => setFees(f))
      .catch((err) => console.error("[StoreDashboard] fees:", err));
  }, [brandKey]);

  // Convert store's weekly history to chart data
  const chartData: WeeklyDataPoint[] = useMemo(() => {
    return store.weeklyHistory.map((h) => ({
      week: h.week,
      weekLabel: h.weekLabel,
      sales: h.sales,
      grossSales: h.grossSales ?? h.sales,
      tax: h.tax === undefined ? 0 : h.tax,
      traffic: h.traffic,
      salesGrowthPercent: h.salesGrowthPercent,
    }));
  }, [store.weeklyHistory]);

  // Sales trend chart options
  const salesChartOptions = useMemo(() => {
    const categories = chartData.map((d) => d.weekLabel);

    return {
      chart: {
        type: "area",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
        zoom: { enabled: false },
      },
      colors: ["#10b981"],
      stroke: {
        width: 3,
        curve: "smooth" as const,
      },
      fill: {
        type: "gradient",
        gradient: {
          shade: "dark",
          type: "vertical",
          opacityFrom: 0.4,
          opacityTo: 0.05,
          stops: [0, 100],
        },
      },
      dataLabels: { enabled: false },
      xaxis: {
        categories,
        labels: {
          style: {
            colors: "#6e829f",
            fontSize: "11px",
          },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        title: {
          text: "Sales ($)",
          style: { color: "#6e829f", fontSize: "11px" },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (val: number) =>
            val >= 1000 ? `$${(val / 1000).toFixed(0)}K` : `$${val}`,
        },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
      },
      tooltip: {
        theme: "dark",
        y: {
          formatter: (val: number) => `$${val.toLocaleString()}`,
        },
      },
      markers: {
        size: 4,
        strokeWidth: 0,
        hover: { size: 6 },
      },
    };
  }, [chartData]);

  // Traffic chart options
  const trafficChartOptions = useMemo(() => {
    const categories = chartData.map((d) => d.weekLabel);

    return {
      chart: {
        type: "bar",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
      },
      colors: ["#3b82f6"],
      plotOptions: {
        bar: {
          borderRadius: 4,
          columnWidth: "60%",
        },
      },
      dataLabels: { enabled: false },
      xaxis: {
        categories,
        labels: {
          style: {
            colors: "#6e829f",
            fontSize: "11px",
          },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        title: {
          text: "Traffic",
          style: { color: "#6e829f", fontSize: "11px" },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (val: number) => Math.round(val).toString(),
        },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
      },
      tooltip: {
        theme: "dark",
        y: {
          formatter: (val: number) => val.toLocaleString(),
        },
      },
    };
  }, [chartData]);

  // Growth comparison chart options
  const growthChartOptions = useMemo(() => {
    const categories = chartData.map((d) => d.weekLabel);

    return {
      chart: {
        type: "line",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
        zoom: { enabled: false },
      },
      colors: ["#10b981", "#fbbf24"],
      stroke: {
        width: [3, 3],
        curve: "smooth" as const,
        dashArray: [0, 5],
      },
      dataLabels: { enabled: false },
      xaxis: {
        categories,
        labels: {
          style: {
            colors: "#6e829f",
            fontSize: "11px",
          },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        title: {
          text: "Growth %",
          style: { color: "#6e829f", fontSize: "11px" },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (val: number) => `${val.toFixed(1)}%`,
        },
      },
      legend: {
        show: false,
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
      },
      tooltip: {
        theme: "dark",
        y: {
          formatter: (val: number) => `${val.toFixed(1)}%`,
        },
      },
      markers: {
        size: 4,
        strokeWidth: 0,
        hover: { size: 6 },
      },
      annotations: {
        yaxis: [
          {
            y: 0,
            borderColor: "rgba(255,255,255,0.3)",
            strokeDashArray: 0,
          },
        ],
      },
    };
  }, [chartData]);

  const salesSeries = useMemo(
    () => [{ name: "Sales", data: chartData.map((d) => d.sales) }],
    [chartData],
  );

  const trafficSeries = useMemo(
    () => [{ name: "Traffic", data: chartData.map((d) => d.traffic) }],
    [chartData],
  );

  const growthSeries = useMemo(
    () => [
      {
        name: "Sales Growth",
        data: chartData.map((d) => d.salesGrowthPercent),
      },
    ],
    [chartData],
  );

  // Calculate average sales growth
  const avgSalesGrowth = useMemo(() => {
    const growth = chartData.map((week) => week.salesGrowthPercent);
    const comparable =
      brandKey === "mooyah" ? growth.filter(Number.isFinite) : growth;
    return comparable.length
      ? comparable.reduce((sum, percent) => sum + percent, 0) /
          comparable.length
      : brandKey === "mooyah"
        ? NaN
        : 0;
  }, [brandKey, chartData]);

  return (
    <Fragment>
      <Seo title={`${store.storeName} - Store Dashboard`} />

      {/* Header Section */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <Link
              href={`/app/analytics/weekly-sales?brand=${brandKey}`}
              passHref
              legacyBehavior
            >
              <Button as="a" variant="link" className="p-0 text-muted">
                <i className="ri-arrow-left-line fs-18"></i>
              </Button>
            </Link>
            <h1 className="page-title fw-semibold fs-20 mb-0">
              {store.storeName}
            </h1>
            <Badge
              bg={
                store.type === "corporate"
                  ? "primary-transparent"
                  : "success-transparent"
              }
              className="ms-2 text-capitalize"
            >
              {store.type}
            </Badge>
            {store.isComp && (
              <Badge bg="info-transparent" className="ms-1">
                COMP
              </Badge>
            )}
          </div>
          <p className="text-muted fs-13 mb-0 ms-4 ps-2">
            {store.city}, {store.state} · {store.region} · {store.storeId}
          </p>
        </div>
      </div>

      {/* KPI Tiles Row */}
      <Row className="mb-4">
        <Col xl={3} lg={6} className="mb-3 mb-xl-0">
          <KPITile
            title="Weekly Sales"
            value={
              store.reported === false ? "—" : formatCurrency(store.weeklySales)
            }
            changePercent={store.salesChangePercent}
            changeLabel={
              brandKey === "mooyah" ? "vs last year" : "vs last week"
            }
            icon="ri-money-dollar-circle-line"
            iconColor="#10b981"
          />
        </Col>
        <Col xl={3} lg={6} className="mb-3 mb-xl-0">
          <KPITile
            title="Weekly Traffic"
            value={
              store.reported === false ? "—" : formatNumber(store.weeklyTraffic)
            }
            changePercent={store.trafficChangePercent}
            changeLabel={
              brandKey === "mooyah" ? "vs last year" : "vs last week"
            }
            icon="ri-group-line"
            iconColor="#3b82f6"
          />
        </Col>
        <Col xl={3} lg={6} className="mb-3 mb-xl-0">
          <KPITile
            title="Avg Sales Growth"
            value={
              Number.isFinite(avgSalesGrowth)
                ? `${avgSalesGrowth.toFixed(1)}%`
                : "—"
            }
            changePercent={avgSalesGrowth}
            changeLabel="avg over period"
            icon="ri-line-chart-line"
            iconColor="#8b5cf6"
          />
        </Col>
        <Col xl={3} lg={6}>
          <Card className="custom-card h-100">
            <Card.Body className="p-4">
              <span className="text-muted fs-13 d-block mb-2">Store Info</span>
              <div className="d-flex flex-column gap-1">
                <div className="d-flex justify-content-between">
                  <span className="text-muted fs-12">LY Sales Quartile:</span>
                  <span className="fs-12 fw-medium">{store.salesBand}</span>
                </div>
                <div className="d-flex justify-content-between">
                  <span className="text-muted fs-12">Region:</span>
                  <span className="fs-12 fw-medium">{displayRegion}</span>
                </div>
                {store.franchisee && (
                  <div className="d-flex justify-content-between">
                    <span className="text-muted fs-12">Franchisee:</span>
                    <span className="fs-12 fw-medium">{store.franchisee}</span>
                  </div>
                )}
              </div>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {/* Charts Row 1 */}
      <Row className="mb-4">
        <Col xl={6} className="mb-4 mb-xl-0">
          <Card className="custom-card h-100">
            <Card.Header className="d-flex justify-content-between align-items-center">
              <Card.Title className="mb-0 fs-15">Weekly Sales Trend</Card.Title>
              <div className="d-flex align-items-center gap-2">
                <span
                  className="d-inline-block rounded-circle"
                  style={{ width: 8, height: 8, backgroundColor: "#10b981" }}
                ></span>
                <span className="text-muted fs-12">Sales</span>
              </div>
            </Card.Header>
            <Card.Body>
              <SpkApexcharts
                chartOptions={salesChartOptions}
                chartSeries={salesSeries}
                type="area"
                width="100%"
                height={280}
              />
            </Card.Body>
          </Card>
        </Col>
        <Col xl={6}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex justify-content-between align-items-center">
              <Card.Title className="mb-0 fs-15">Weekly Traffic</Card.Title>
              <div className="d-flex align-items-center gap-2">
                <span
                  className="d-inline-block rounded-circle"
                  style={{ width: 8, height: 8, backgroundColor: "#3b82f6" }}
                ></span>
                <span className="text-muted fs-12">Traffic</span>
              </div>
            </Card.Header>
            <Card.Body>
              <SpkApexcharts
                chartOptions={trafficChartOptions}
                chartSeries={trafficSeries}
                type="bar"
                width="100%"
                height={280}
              />
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {/* Growth Chart */}
      <Row className="mb-4">
        <Col xs={12}>
          <Card className="custom-card">
            <Card.Header className="d-flex justify-content-between align-items-center">
              <Card.Title className="mb-0 fs-15">
                Weekly Sales Growth %
              </Card.Title>
              <div className="d-flex align-items-center gap-2">
                <span
                  className="d-inline-block rounded-circle"
                  style={{ width: 8, height: 8, backgroundColor: "#10b981" }}
                ></span>
                <span className="text-muted fs-12">Sales Growth</span>
              </div>
            </Card.Header>
            <Card.Body>
              <SpkApexcharts
                chartOptions={growthChartOptions}
                chartSeries={growthSeries}
                type="line"
                width="100%"
                height={300}
              />
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {/* Sales Cash Flow Chart */}
      {chartData.length > 0 && (
        <Row className="mb-4">
          <Col xs={12}>
            <SalesCashFlowChart
              weeklyData={chartData}
              title={`${store.storeName} — Weekly Cash Flow`}
            />
          </Col>
        </Row>
      )}

      {/* EzCater Fee Composition */}
      {fees.length > 0 && (
        <Row className="mb-4">
          <Col xs={12}>
            <CateringFeeBreakdown fees={fees} scopeLabel="this store" />
          </Col>
        </Row>
      )}

      {/* Weather + Delivery Map Row */}
      {store.latitude !== 0 && (
        <Row className="mb-4">
          {/* Weather Widget */}
          <Col xl={4} className="mb-4 mb-xl-0">
            <WeatherWidget
              lat={store.latitude}
              lng={store.longitude}
              label={`${store.storeName}`}
            />
          </Col>

          {/* Delivery Trade-Area Map */}
          <Col xl={8}>
            <Card className="custom-card">
              <Card.Header className="d-flex justify-content-between align-items-center">
                <Card.Title className="mb-0 fs-15">
                  <i className="ri-map-pin-range-line me-2 text-warning" />
                  Catering Delivery Trade Area
                </Card.Title>
                <span className="text-muted fs-12">
                  {deliveries.length > 0
                    ? `${deliveries.length} delivery customer${deliveries.length !== 1 ? "s" : ""} shown`
                    : "No delivery data on file"}
                </span>
              </Card.Header>
              <Card.Body className="p-0" style={{ height: 320 }}>
                <StoreDeliveryMap
                  storeLat={store.latitude}
                  storeLng={store.longitude}
                  storeName={store.storeName}
                  deliveries={deliveries}
                  radiusMiles={30}
                />
              </Card.Body>
            </Card>
          </Col>
        </Row>
      )}
    </Fragment>
  );
}
