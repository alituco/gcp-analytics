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
import { cohortData } from "../data/placeholderData";

import type {
  CateringTimeRange,
  CustomerType,
  CustomerTag,
  CateringCustomer,
} from "../types";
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
        <span style={{ fontSize: "0.8rem", color: "#8b95a8" }}>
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
      style={{ height: "100%", background: "#141418", minHeight: 360 }}
    >
      <span style={{ fontSize: "0.8rem", color: "#8b95a8" }}>Loading map…</span>
    </div>
  ),
});

const CateringFlowDiagram = dynamic(() => import("./CateringFlowDiagram"), {
  ssr: false,
});

const DEMO_AS_OF = "2026-03-07";

const ALL_TAGS: CustomerTag[] = [
  "at_risk",
  "slowing_down",
  "high_growth",
  "high_value",
  "new_customer",
];

const TAG_META: Record<
  CustomerTag,
  { label: string; emoji: string; color: string; border: string }
> = {
  at_risk: { label: "At Risk", emoji: "🔴", color: "#ef4444", border: "rgba(239,68,68,0.4)" },
  slowing_down: { label: "Slowing", emoji: "🟡", color: "#f59e0b", border: "rgba(245,158,11,0.4)" },
  high_growth: { label: "Growing", emoji: "🟢", color: "#10b981", border: "rgba(16,185,129,0.4)" },
  high_value: { label: "High Value", emoji: "🔵", color: "#3b82f6", border: "rgba(59,130,246,0.4)" },
  new_customer: { label: "New", emoji: "🟣", color: "#8b5cf6", border: "rgba(139,92,246,0.4)" },
};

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

function normalizeAddr(a: string): string {
  return a
    .toLowerCase()
    .replace(/[^a-z0-9]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 30);
}

// ── Component ────────────────────────────────────────────────────────────────
const CateringDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<CateringTimeRange>("3M");
  const [customerType, setCustomerType] = useState<CustomerType>("all");
  const [activeTags, setActiveTags] = useState<CustomerTag[]>([]);
  const [selectedMapStore, setSelectedMapStore] = useState<string | null>(null);

  const { loading, error, kpis, customers, fees, flow, validation } =
    useCateringDashboard(timeRange, customerType);

  // Geocoded delivery pins — fetched once
  const [deliveries, setDeliveries] = useState<CateringDeliveryPin[]>([]);
  useEffect(() => {
    fetchCateringGeocoded()
      .then(setDeliveries)
      .catch((err: unknown) =>
        console.warn("[catering/geocoded] geocoding unavailable:", err),
      );
  }, []);

  // Build address → company name map from geocoded pins
  const companyNameMap = useMemo(() => {
    const map = new Map<string, string>();
    deliveries.forEach((d) => {
      if (d.name && d.name !== "Unknown") {
        map.set(normalizeAddr(d.address), d.name);
      }
    });
    return map;
  }, [deliveries]);

  // Enrich corporate customers with company name from geocoded delivery location
  const enrichedCustomers = useMemo<CateringCustomer[]>(() => {
    return customers.map((c) => {
      if (c.type !== "corporate") return c;
      const key = normalizeAddr(c.deliveryAddress);
      const companyName = companyNameMap.get(key);
      return companyName ? { ...c, companyName } : c;
    });
  }, [customers, companyNameMap]);

  // Filter customers by active tags (client-side; any match)
  const filteredCustomers = useMemo(() => {
    if (activeTags.length === 0) return enrichedCustomers;
    return enrichedCustomers.filter((c) =>
      activeTags.some((t) => c.tags.includes(t)),
    );
  }, [enrichedCustomers, activeTags]);

  const toggleTag = (tag: CustomerTag) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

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
      labels: { colors: "#9ca3af" },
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
    stroke: { width: 2, colors: ["#141418"] },
  };

  const highRisk = engagementOpps.filter((o) => o.priority === "high").length;

  // Store names list for map dropdown (from validation)
  const storeNames = useMemo(
    () =>
      [...new Set(validation.map((v) => v.store_name).filter(Boolean))].sort(),
    [validation],
  );

  return (
    <Fragment>
      <Seo title="Catering Dashboard" />

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2">
            <h5
              className="mb-0 fw-semibold"
              style={{ color: "#e8eaf0", letterSpacing: "-0.3px" }}
            >
              Catering Dashboard
            </h5>
            <Badge
              bg="warning"
              text="dark"
              style={{ fontSize: "0.63rem", fontWeight: 600 }}
            >
              Demo · {DEMO_AS_OF}
            </Badge>
          </div>
          <div className="d-flex align-items-center gap-2 mt-1">
            <i
              className="ri-store-2-line"
              style={{ color: "#6b7280", fontSize: "0.78rem" }}
            />
            <span style={{ fontSize: "0.76rem", color: "#6b7280" }}>
              Rusty Taco — {validation.length} locations
            </span>
            {highRisk > 0 && (
              <Badge bg="danger" style={{ fontSize: "0.65rem" }}>
                {highRisk} at risk
              </Badge>
            )}
          </div>
        </div>

        <div className="d-flex flex-wrap gap-2 align-items-center">
          {loading && <Spinner size="sm" variant="secondary" />}

          {/* Time range */}
          {(["1M", "3M", "6M", "1Y"] as CateringTimeRange[]).map((r) => (
            <button
              key={r}
              onClick={() => setTimeRange(r)}
              style={{
                background:
                  timeRange === r
                    ? "#6366f1"
                    : "rgba(255,255,255,0.04)",
                border: `1px solid ${timeRange === r ? "#6366f1" : "rgba(255,255,255,0.08)"}`,
                color: timeRange === r ? "#fff" : "#9ca3af",
                borderRadius: 6,
                padding: "3px 11px",
                fontSize: "0.74rem",
                cursor: "pointer",
                transition: "all 0.15s",
              }}
            >
              {r}
            </button>
          ))}

          {/* Corporate / Individual */}
          <Form.Select
            size="sm"
            value={customerType}
            onChange={(e) => setCustomerType(e.target.value as CustomerType)}
            style={{
              background: "#1a1a20",
              border: "1px solid rgba(255,255,255,0.08)",
              color: "#e8eaf0",
              fontSize: "0.78rem",
              width: "auto",
            }}
          >
            <option value="all">All Customers</option>
            <option value="corporate">Corporate</option>
            <option value="individual">Individual</option>
          </Form.Select>
        </div>
      </div>

      {/* ── Tag filter pills ─────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap gap-2 align-items-center mb-4">
        <span style={{ fontSize: "0.72rem", color: "#6b7280" }}>
          Filter by tag:
        </span>
        <button
          onClick={() => setActiveTags([])}
          style={{
            background:
              activeTags.length === 0
                ? "rgba(99,102,241,0.15)"
                : "rgba(255,255,255,0.03)",
            border: `1px solid ${activeTags.length === 0 ? "rgba(99,102,241,0.5)" : "rgba(255,255,255,0.07)"}`,
            color: activeTags.length === 0 ? "#818cf8" : "#6b7280",
            borderRadius: 20,
            padding: "3px 12px",
            fontSize: "0.71rem",
            cursor: "pointer",
            transition: "all 0.15s",
          }}
        >
          All
        </button>
        {ALL_TAGS.map((tag) => {
          const meta = TAG_META[tag];
          const active = activeTags.includes(tag);
          return (
            <button
              key={tag}
              onClick={() => toggleTag(tag)}
              style={{
                background: active
                  ? `${meta.color}18`
                  : "rgba(255,255,255,0.03)",
                border: `1px solid ${active ? meta.border : "rgba(255,255,255,0.07)"}`,
                color: active ? meta.color : "#9ca3af",
                borderRadius: 20,
                padding: "3px 12px",
                fontSize: "0.71rem",
                cursor: "pointer",
                transition: "all 0.15s",
                fontWeight: active ? 500 : 400,
              }}
            >
              {meta.emoji} {meta.label}
            </button>
          );
        })}
        {activeTags.length > 0 && (
          <span style={{ fontSize: "0.69rem", color: "#6b7280" }}>
            {filteredCustomers.length} matching
          </span>
        )}
      </div>

      {/* ── Error state ─────────────────────────────────────────────────── */}
      {error && (
        <div
          className="mb-4 p-3 rounded"
          style={{
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.25)",
            color: "#fca5a5",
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
            <Card
              className="custom-card h-100"
              style={{ border: "1px solid rgba(255,255,255,0.06)" }}
            >
              <Card.Body className="p-3">
                <div className="d-flex align-items-center gap-2 mb-2">
                  {kpi.icon && (
                    <i
                      className={`${kpi.icon} fs-5`}
                      style={{ color: i === 5 ? "#ef4444" : "#6366f1" }}
                    />
                  )}
                  <div style={{ fontSize: "0.67rem", color: "#6b7280" }}>
                    {kpi.label}
                  </div>
                </div>
                <div
                  className="fw-bold"
                  style={{
                    fontSize: "1.2rem",
                    color:
                      i === 5 && kpi.value > 0 ? "#ef4444" : "#e8eaf0",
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
          <Card
            className="custom-card h-100"
            style={{ border: "1px solid rgba(255,255,255,0.06)" }}
          >
            <Card.Header className="d-flex align-items-center justify-content-between gap-2">
              <Card.Title as="h6" className="mb-0 fw-semibold" style={{ color: "#e8eaf0" }}>
                <i className="ri-map-2-line me-2 text-primary" />
                Store Locations
              </Card.Title>
              <Form.Select
                size="sm"
                value={selectedMapStore ?? ""}
                onChange={(e) =>
                  setSelectedMapStore(e.target.value || null)
                }
                style={{
                  background: "#1a1a20",
                  border: "1px solid rgba(255,255,255,0.08)",
                  color: "#e8eaf0",
                  fontSize: "0.75rem",
                  width: "auto",
                  maxWidth: 180,
                }}
              >
                <option value="">All stores</option>
                {storeNames.map((n) => (
                  <option key={n} value={n ?? ""}>
                    {n}
                  </option>
                ))}
              </Form.Select>
            </Card.Header>
            <Card.Body className="p-2" style={{ height: 380 }}>
              <CateringMap
                validation={validation}
                deliveries={deliveries}
                selectedStore={selectedMapStore}
                onStoreSelect={setSelectedMapStore}
              />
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
          <Card
            className="custom-card h-100"
            style={{ border: "1px solid rgba(255,255,255,0.06)" }}
          >
            <Card.Header>
              <Card.Title
                as="h6"
                className="mb-0 fw-semibold"
                style={{ color: "#e8eaf0" }}
              >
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
