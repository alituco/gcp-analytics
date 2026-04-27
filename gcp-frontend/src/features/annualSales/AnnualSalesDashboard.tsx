import React, { Fragment, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Badge,
  ButtonGroup,
  Button,
  Card,
  Col,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import Link from "next/link";
import { fetchAnnualDashboard, type AnnualDashboardResponse } from "./api";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

function fmt$(v: number): string {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtNum(v: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(v));
}

function YoyChip({ value }: { value: number }) {
  const pos = value >= 0;
  return (
    <span
      className={`d-inline-flex align-items-center gap-1 ${pos ? "text-success" : "text-danger"} fs-12`}
    >
      <i className={`ri-arrow-${pos ? "up" : "down"}-s-line`}></i>
      {pos ? "+" : ""}
      {value.toFixed(1)}% YoY
    </span>
  );
}

interface KpiCardProps {
  title: string;
  value: string;
  yoyPct?: number;
  icon: string;
  iconColor: string;
}

function KpiCard({ title, value, yoyPct, icon, iconColor }: KpiCardProps) {
  return (
    <Card className="custom-card h-100">
      <Card.Body className="p-4">
        <div className="d-flex justify-content-between align-items-start">
          <div>
            <span className="text-muted fs-13 d-block mb-2">{title}</span>
            <h3 className="fw-semibold mb-2">{value}</h3>
            {yoyPct !== undefined && <YoyChip value={yoyPct} />}
          </div>
          <div
            className="d-flex align-items-center justify-content-center rounded-circle"
            style={{
              width: 48,
              height: 48,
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

export default function AnnualSalesDashboard() {
  const [year, setYear] = useState<number | null>(null); // null = use backend default
  const [latestYear, setLatestYear] = useState<number | null>(null);
  const [data, setData] = useState<AnnualDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetchAnnualDashboard(year ?? undefined)
      .then((r) => {
        setData(r);
        setLatestYear((prev) => prev ?? r.year);
        // On first load, sync local year selector to backend's resolved year
        if (year === null) setYear(r.year);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Load error"),
      )
      .finally(() => setLoading(false));
  }, [year]);

  // Year options: current year and two prior years
  const yearOptions = useMemo(() => {
    const anchorYear = latestYear ?? data?.year;
    if (!anchorYear) return [];
    return [anchorYear - 2, anchorYear - 1, anchorYear].filter(
      (y) => y >= 2020,
    );
  }, [data, latestYear]);

  // Monthly trend chart options
  const monthlyChartOptions = useMemo(() => {
    if (!data) return {};
    const categories = data.monthlyTrend.map((m) => m.monthLabel);
    return {
      chart: {
        type: "bar",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
      },
      colors: ["#8b5cf6", "#cbd5e1"],
      plotOptions: {
        bar: { borderRadius: 4, columnWidth: "65%", groupPadding: 0.1 },
      },
      dataLabels: { enabled: false },
      xaxis: {
        categories,
        labels: { style: { colors: "#6e829f", fontSize: "11px" } },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: {
        labels: {
          style: { colors: "#6e829f" },
          formatter: (v: number) => fmt$(v),
        },
      },
      legend: {
        show: true,
        labels: { colors: "#8f9fb5" },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
      },
      tooltip: {
        theme: "dark",
        y: { formatter: (v: number) => fmt$(v) },
      },
    };
  }, [data]);

  const monthlyChartSeries = useMemo(() => {
    if (!data) return [];
    return [
      {
        name: `${data.year}`,
        data: data.monthlyTrend.map((m) => Math.round(m.netSales)),
      },
      {
        name: `${data.yearLY}`,
        data: data.monthlyTrend.map((m) => Math.round(m.lyNetSales)),
      },
    ];
  }, [data]);

  return (
    <Fragment>
      <Seo title="Annual Sales" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Annual Sales</h1>
          <p className="text-muted fs-13 mb-0">
            {data
              ? `Full-year performance · ${data.kpis.storeCount} stores · ${data.year}`
              : "Loading…"}
          </p>
        </div>
        {yearOptions.length > 0 && (
          <ButtonGroup size="sm">
            {yearOptions.map((y) => (
              <Button
                key={y}
                variant={year === y ? "primary" : "outline-secondary"}
                onClick={() => setYear(y)}
                style={{ fontSize: "12px" }}
              >
                {y}
              </Button>
            ))}
          </ButtonGroup>
        )}
      </div>

      {loading && (
        <div className="d-flex justify-content-center py-5">
          <Spinner animation="border" variant="primary" />
        </div>
      )}

      {error && (
        <Card className="custom-card">
          <Card.Body className="text-center py-4">
            <i className="ri-error-warning-line fs-1 text-danger mb-3 d-block"></i>
            <p className="text-muted">{error}</p>
          </Card.Body>
        </Card>
      )}

      {!loading && data && (
        <>
          {/* KPI tiles */}
          <Row className="mb-4">
            <Col xl={3} lg={6} className="mb-3 mb-xl-0">
              <KpiCard
                title="Total Annual Sales"
                value={fmt$(data.kpis.netSales)}
                yoyPct={data.kpis.netSalesYoyPct}
                icon="ri-money-dollar-circle-line"
                iconColor="#8b5cf6"
              />
            </Col>
            <Col xl={3} lg={6} className="mb-3 mb-xl-0">
              <KpiCard
                title="Total Transactions"
                value={fmtNum(data.kpis.transCount)}
                yoyPct={data.kpis.transCountYoyPct}
                icon="ri-receipt-line"
                iconColor="#3b82f6"
              />
            </Col>
            <Col xl={3} lg={6} className="mb-3 mb-xl-0">
              <KpiCard
                title="Avg Unit Volume (AUV)"
                value={fmt$(data.kpis.auv)}
                icon="ri-bar-chart-box-line"
                iconColor="#10b981"
              />
            </Col>
            <Col xl={3} lg={6}>
              <KpiCard
                title="Avg Check"
                value={`$${data.kpis.avgCheck.toFixed(2)}`}
                icon="ri-price-tag-3-line"
                iconColor="#f59e0b"
              />
            </Col>
          </Row>

          {/* Monthly Trend Chart */}
          <Row className="mb-4">
            <Col xs={12}>
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0 fs-15">
                    Month-by-Month Sales · {data.year} vs {data.yearLY}
                  </Card.Title>
                </Card.Header>
                <Card.Body>
                  <SpkApexcharts
                    chartOptions={monthlyChartOptions}
                    chartSeries={monthlyChartSeries}
                    type="bar"
                    width="100%"
                    height={320}
                  />
                </Card.Body>
              </Card>
            </Col>
          </Row>

          {/* Store Rankings */}
          <Row>
            <Col xs={12}>
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0 fs-15">
                    Store Rankings · {data.year}
                  </Card.Title>
                </Card.Header>
                <Card.Body className="p-0">
                  <div style={{ overflowX: "auto" }}>
                    <Table
                      hover
                      className="mb-0 text-nowrap"
                      style={{ fontSize: "13px" }}
                    >
                      <thead>
                        <tr>
                          <th className="ps-4 py-3 text-muted fw-medium">#</th>
                          <th className="py-3 text-muted fw-medium">Store</th>
                          <th className="py-3 text-muted fw-medium">
                            Location
                          </th>
                          <th className="py-3 text-end text-muted fw-medium">
                            Annual Sales
                          </th>
                          <th className="py-3 text-end text-muted fw-medium">
                            Transactions
                          </th>
                          <th className="py-3 text-end text-muted fw-medium pe-4">
                            Avg Check
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.storeRankings.map((s) => (
                          <tr key={s.storeId}>
                            <td className="ps-4 py-3">
                              <span className="text-muted fw-medium">
                                {s.rank}
                              </span>
                            </td>
                            <td className="py-3">
                              <Link
                                href={`/app/analytics/store/${s.storeId}`}
                                className="text-decoration-none fw-medium"
                              >
                                {s.storeName}
                              </Link>
                              {s.isComp && (
                                <Badge
                                  bg="info-transparent"
                                  className="ms-2 fs-10 py-1"
                                >
                                  COMP
                                </Badge>
                              )}
                            </td>
                            <td className="py-3 text-muted">
                              {[s.city, s.state].filter(Boolean).join(", ")}
                            </td>
                            <td className="py-3 text-end fw-semibold">
                              {fmt$(s.netSales)}
                            </td>
                            <td className="py-3 text-end text-muted">
                              {fmtNum(s.transCount)}
                            </td>
                            <td className="py-3 text-end text-muted pe-4">
                              ${s.avgCheck.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          </Row>
        </>
      )}
    </Fragment>
  );
}
