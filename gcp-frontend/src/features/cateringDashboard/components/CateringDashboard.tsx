import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, Form, Badge, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import CustomerLifecycleTable from "./CustomerLifecycleTable";
import RetentionCohortChart from "./RetentionCohortChart";
import EngagementPanel from "./EngagementPanel";
import CateringFeeBreakdown from "./CateringFeeBreakdown";
import CateringValidationPanel from "./CateringValidationPanel";

import { useCateringDashboard } from "../hooks/useCateringDashboard";
import { cohortData } from "../data/placeholderData"; // cohort still placeholder until historical data is loaded

import type { CateringTimeRange, CustomerType, TagFilter } from "../types";
import {
  fetchCateringGeocoded,
  type CateringDeliveryPin,
} from "../api/cateringApi";

// ── Dynamic imports ──────────────────────────────────────────────────────────
const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  {
    ssr: false,
    loading: () => (
      <div
        className="d-flex justify-content-center align-items-center"
        style={{ height: 200 }}
      >
        <span className="text-muted" style={{ fontSize: "0.8rem" }}>
          Loading chart…
        </span>
      </div>
    ),
  },
);

const CateringMap = dynamic(() => import("./CateringMapInner"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex justify-content-center align-items-center rounded-3"
      style={{ height: "100%", background: "#1e1e22", minHeight: 360 }}
    >
      <span className="text-muted" style={{ fontSize: "0.8rem" }}>
        Loading map…
      </span>
    </div>
  ),
});

const CateringFlowDiagram = dynamic(() => import("./CateringFlowDiagram"), {
  ssr: false,
});

const DEMO_AS_OF = "2026-03-07";

// ── Helpers ──────────────────────────────────────────────────────────────────
function formatKPIValue(
  value: number,
  format: "currency" | "number" | "percent",
): string {
  if (format === "currency") {
    if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
    if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
    return `$${value.toFixed(0)}`;
  }
  if (format === "percent") return `${value.toFixed(1)}%`;
  return value.toLocaleString();
}

// ── Component ────────────────────────────────────────────────────────────────
const CateringDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<CateringTimeRange>("3M");
  const [customerType, setCustomerType] = useState<CustomerType>("all");
  const [tagFilter, setTagFilter] = useState<TagFilter>("all");
  const { loading, error, kpis, customers, fees, flow, validation } =
    useCateringDashboard(timeRange, customerType);

  // Geocoded delivery pins — fetched once, cached in state
  const [deliveries, setDeliveries] = useState<CateringDeliveryPin[]>([]);
  useEffect(() => {
    fetchCateringGeocoded()
      .then(setDeliveries)
      .catch((err: unknown) =>
        console.warn("[catering/geocoded] geocoding unavailable:", err),
      );
  }, []);

  // Filter customers by tag client-side
  const filteredCustomers = useMemo(() => {
    if (tagFilter === "all") return customers;
    return customers.filter((c) => c.tags.includes(tagFilter));
  }, [customers, tagFilter]);

  const engagementOpps = useMemo(
    () =>
      filteredCustomers
        .filter((c) => c.churnScore >= 50)
        .sort((a, b) => b.churnScore - a.churnScore)
        .slice(0, 20)
        .map((c) => ({
          customerId: c.id,
          customerName: c.name,
          reason:
            c.category === "churn_risk"
              ? "No orders in 45+ days"
              : "Order frequency declining",
          daysSinceOrder: c.daysSinceLastOrder,
          ltv: c.ltv,
          churnScore: c.churnScore,
          suggestedAction:
            c.ltv > 500
              ? "Send VIP re-engagement offer"
              : "Send standard re-engagement email",
          priority:
            c.churnScore >= 80
              ? ("high" as const)
              : c.churnScore >= 60
                ? ("medium" as const)
                : ("low" as const),
          email: c.email,
          phone: c.phone,
        })),
    [filteredCustomers],
  );

  // Category donut
  const categoryCount = useMemo(() => {
    const counts: Record<string, number> = {
      "First-Time": 0,
      Occasional: 0,
      Repeat: 0,
      VIP: 0,
      "Churn Risk": 0,
      Dormant: 0,
    };
    const map: Record<string, string> = {
      first_time: "First-Time",
      occasional: "Occasional",
      repeat: "Repeat",
      vip: "VIP",
      churn_risk: "Churn Risk",
      dormant: "Dormant",
    };
    filteredCustomers.forEach((c) => {
      const label = map[c.category];
      if (label) counts[label]++;
    });
    return counts;
  }, [filteredCustomers]);

  const categoryChartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "donut",
      background: "transparent",
      toolbar: { show: false },
    },
    labels: Object.keys(categoryCount),
    colors: ["#3b82f6", "#f59e0b", "#10b981", "#8b5cf6", "#ef4444", "#6e829f"],
    legend: {
      show: true,
      position: "bottom",
      labels: { colors: "#cdd5e0" },
      fontSize: "11px",
    },
    dataLabels: { enabled: false },
    plotOptions: {
      pie: {
        donut: {
          size: "65%",
          labels: {
            show: true,
            total: {
              show: true,
              label: "Total",
              color: "#6e829f",
              fontSize: "11px",
              formatter: () => `${filteredCustomers.length}`,
            },
          },
        },
      },
    },
    tooltip: {
      theme: "dark",
      y: { formatter: (v: number) => `${v} customers` },
    },
    stroke: { width: 2, colors: ["#19191c"] },
  };

  const highRisk = engagementOpps.filter((o) => o.priority === "high").length;

  return (
    <Fragment>
      <Seo title="Catering Dashboard" />

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2">
            <h5 className="mb-0 fw-semibold" style={{ color: "#cdd5e0" }}>
              Catering Dashboard
            </h5>
            <Badge bg="warning" text="dark" style={{ fontSize: "0.66rem" }}>
              Demo • As of {DEMO_AS_OF}
            </Badge>
          </div>
          <div className="d-flex align-items-center gap-2 mt-1">
            <i
              className="ri-store-2-line"
              style={{ color: "#6e829f", fontSize: "0.8rem" }}
            />
            <span style={{ fontSize: "0.78rem", color: "#6e829f" }}>
              Rusty Taco — {validation.length} locations
            </span>
            {highRisk > 0 && (
              <Badge bg="danger" style={{ fontSize: "0.68rem" }}>
                {highRisk} at risk
              </Badge>
            )}
          </div>
        </div>

        <div className="d-flex flex-wrap gap-2 align-items-center">
          {loading && <Spinner size="sm" variant="secondary" />}

          {(["1M", "3M", "6M", "1Y"] as CateringTimeRange[]).map((r) => (
            <button
              key={r}
              onClick={() => setTimeRange(r)}
              style={{
                background:
                  timeRange === r ? "#6366f1" : "rgba(255,255,255,0.04)",
                border: "1px solid rgba(255,255,255,0.08)",
                color: timeRange === r ? "#fff" : "#6e829f",
                borderRadius: 6,
                padding: "3px 10px",
                fontSize: "0.75rem",
                cursor: "pointer",
              }}
            >
              {r}
            </button>
          ))}

          <Form.Select
            size="sm"
            value={customerType}
            onChange={(e) => setCustomerType(e.target.value as CustomerType)}
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
            }}
          >
            <option value="all">All Customers</option>
            <option value="corporate">Corporate</option>
            <option value="individual">Individual</option>
          </Form.Select>

          <Form.Select
            size="sm"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value as TagFilter)}
            style={{
              background: "#1e1e22",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#cdd5e0",
              fontSize: "0.8rem",
              width: "auto",
            }}
          >
            <option value="all">All Tags</option>
            <option value="at_risk">🔴 At Risk</option>
            <option value="slowing_down">🟡 Slowing Down</option>
            <option value="high_growth">🟢 High Growth</option>
            <option value="high_value">🔵 High Value</option>
            <option value="new_customer">🟣 New Customer</option>
          </Form.Select>
        </div>
      </div>

      {/* ── Error state ─────────────────────────────────────────────────── */}
      {error && (
        <div
          className="mb-4 p-3 rounded"
          style={{
            background: "rgba(239,68,68,0.1)",
            border: "1px solid rgba(239,68,68,0.3)",
            color: "#f87171",
            fontSize: "0.85rem",
          }}
        >
          <i className="ri-error-warning-line me-2" />
          {error}
        </div>
      )}

      {/* ── KPI Cards ───────────────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        {kpis.slice(0, 6).map((kpi, i) => (
          <Col key={i} xs={12} sm={6} md={4} lg={2}>
            <Card className="custom-card h-100">
              <Card.Body className="p-3">
                <div className="d-flex align-items-center gap-2 mb-2">
                  {kpi.icon && (
                    <i
                      className={`${kpi.icon} fs-5`}
                      style={{
                        color: i === 5 ? "#ef4444" : "#6366f1",
                      }}
                    />
                  )}
                  <div style={{ fontSize: "0.68rem", color: "#6e829f" }}>
                    {kpi.label}
                  </div>
                </div>
                <div
                  className="fw-bold"
                  style={{
                    fontSize: "1.2rem",
                    color: i === 5 && kpi.value > 0 ? "#ef4444" : "#cdd5e0",
                    lineHeight: 1.2,
                  }}
                >
                  {formatKPIValue(kpi.value, kpi.format)}
                </div>
              </Card.Body>
            </Card>
          </Col>
        ))}
      </Row>

      {/* ── Revenue Flow Animation ──────────────────────────────────────── */}
      {flow && (
        <Row className="g-3 mb-4">
          <Col xs={12}>
            <CateringFlowDiagram flow={flow} />
          </Col>
        </Row>
      )}

      {/* ── Fee Breakdown + Validation ──────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={5}>
          <CateringFeeBreakdown fees={fees} />
        </Col>
        <Col xs={12} lg={7}>
          <CateringValidationPanel validation={validation} />
        </Col>
      </Row>

      {/* ── Map + Customer Table ─────────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={5}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-map-2-line me-2 text-primary" />
                Store Locations
              </Card.Title>
            </Card.Header>
            <Card.Body className="p-3" style={{ height: 380 }}>
              <CateringMap validation={validation} deliveries={deliveries} />
            </Card.Body>
          </Card>
        </Col>

        <Col xs={12} lg={7}>
          <CustomerLifecycleTable customers={filteredCustomers} />
        </Col>
      </Row>

      {/* ── Cohort + Category + Engagement ──────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12} lg={4}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title as="h6" className="mb-0 fw-semibold">
                <i className="ri-donut-chart-line me-2 text-info" />
                Customer Mix
              </Card.Title>
            </Card.Header>
            <Card.Body className="p-3">
              <SpkApexcharts
                chartOptions={categoryChartOptions}
                chartSeries={Object.values(categoryCount)}
                type="donut"
                height={260}
              />
            </Card.Body>
          </Card>
        </Col>

        <Col xs={12} lg={8}>
          <RetentionCohortChart cohorts={cohortData} />
        </Col>
      </Row>

      {/* ── Engagement Opportunities ────────────────────────────────────── */}
      <Row className="g-3 mb-4">
        <Col xs={12}>
          <EngagementPanel opportunities={engagementOpps} />
        </Col>
      </Row>
    </Fragment>
  );
};

export default CateringDashboard;
