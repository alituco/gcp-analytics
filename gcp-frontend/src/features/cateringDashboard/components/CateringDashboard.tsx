import React, { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { Col, Row, Form, Badge, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import CustomerLifecycleTable from "./CustomerLifecycleTable";
import RetentionCohortChart from "./RetentionCohortChart";
import EngagementPanel from "./EngagementPanel";
import CateringFeeBreakdown from "./CateringFeeBreakdown";
import CateringValidationPanel from "./CateringValidationPanel";

import { useCateringDashboard } from "../hooks/useCateringDashboard";

import type {
  CateringTimeRange,
  CohortRow,
  CustomerType,
  CustomerTag,
  CateringCustomer,
} from "../types";
import {
  fetchCateringGeocoded,
  fetchCateringCohorts,
  type CateringDeliveryPin,
} from "../api/cateringApi";
import { RUSTY_LOCATIONS } from "../data/locations";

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
      style={{ height: "100%", background: "#141418", minHeight: 320 }}
    >
      <span style={{ fontSize: "0.8rem", color: "#8b95a8" }}>Loading map…</span>
    </div>
  ),
});

const CateringFlowDiagram = dynamic(() => import("./CateringFlowDiagram"), {
  ssr: false,
});

const ALL_TAGS: CustomerTag[] = [
  "at_risk",
  "slowing_down",
  "high_growth",
  "high_value",
  "new_customer",
];

const TAG_META: Record<
  CustomerTag,
  { label: string; color: string; border: string }
> = {
  at_risk: {
    label: "At Risk",
    color: "#ef4444",
    border: "rgba(239,68,68,0.4)",
  },
  slowing_down: {
    label: "Slowing",
    color: "#f59e0b",
    border: "rgba(245,158,11,0.4)",
  },
  high_growth: {
    label: "Growing",
    color: "#10b981",
    border: "rgba(16,185,129,0.4)",
  },
  high_value: {
    label: "High Value",
    color: "#3b82f6",
    border: "rgba(59,130,246,0.4)",
  },
  new_customer: {
    label: "New",
    color: "#8b5cf6",
    border: "rgba(139,92,246,0.4)",
  },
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

// ── Component ────────────────────────────────────────────────────────────────
const CateringDashboard: React.FC = () => {
  const [timeRange, setTimeRange] = useState<CateringTimeRange>("3M");
  const [customerType, setCustomerType] = useState<CustomerType>("all");
  const [activeTags, setActiveTags] = useState<CustomerTag[]>([]);
  const [selectedMapStore, setSelectedMapStore] = useState<string | null>(null);

  const { loading, error, kpis, customers, fees, flow, validation } =
    useCateringDashboard(timeRange, customerType);

  // Geocoded delivery pins — re-fetched when timeRange changes
  const [deliveries, setDeliveries] = useState<CateringDeliveryPin[]>([]);
  useEffect(() => {
    fetchCateringGeocoded(timeRange)
      .then(setDeliveries)
      .catch((err: unknown) =>
        console.warn("[catering/geocoded] geocoding unavailable:", err),
      );
  }, [timeRange]);

  // Cohort retention — fetched once (not time-range dependent)
  const [cohorts, setCohorts] = useState<CohortRow[]>([]);
  useEffect(() => {
    fetchCateringCohorts()
      .then((rows) =>
        setCohorts(
          rows.map((r) => ({
            month: r.month,
            cohortSize: r.cohortSize,
            retention: r.retention,
          })),
        ),
      )
      .catch((err: unknown) =>
        console.warn("[catering/cohorts] cohort data unavailable:", err),
      );
  }, []);

  // Filter customers by active tags (client-side; any match)
  const filteredCustomers = useMemo(() => {
    if (activeTags.length === 0) return customers;
    return customers.filter((c) => activeTags.some((t) => c.tags.includes(t)));
  }, [customers, activeTags]);

  const toggleTag = (tag: CustomerTag) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  // KPIs always derived from filteredCustomers so both customerType + tag filters apply
  const displayKpis = useMemo(() => {
    const fc = filteredCustomers;
    // Fall back to server KPIs only when nothing is filtered (more accurate SQL aggregation)
    if (activeTags.length === 0 && customerType === "all") return kpis;
    const totalOrders = fc.reduce((s, c) => s + c.totalOrders, 0);
    const totalRevenue = fc.reduce((s, c) => s + c.ltv, 0);
    const avgOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;
    const repeatCount = fc.filter((c) => c.totalOrders > 1).length;
    const repeatRate = fc.length > 0 ? (repeatCount / fc.length) * 100 : 0;
    const highChurn = fc.filter((c) => c.churnScore >= 50).length;
    return [
      {
        label: "Total Revenue",
        value: totalRevenue,
        format: "currency" as const,
        icon: "ri-money-dollar-circle-line",
      },
      {
        label: "Total Orders",
        value: totalOrders,
        format: "number" as const,
        icon: "ri-shopping-bag-3-line",
      },
      {
        label: "Avg Order Value",
        value: avgOrderValue,
        format: "currency" as const,
        icon: "ri-price-tag-3-line",
      },
      {
        label: "Unique Customers",
        value: fc.length,
        format: "number" as const,
        icon: "ri-user-line",
      },
      {
        label: "Repeat Rate",
        value: repeatRate,
        format: "percent" as const,
        icon: "ri-repeat-line",
      },
      {
        label: "High Churn Risk",
        value: highChurn,
        format: "number" as const,
        icon: "ri-alarm-warning-line",
      },
    ];
  }, [activeTags, customerType, filteredCustomers, kpis]);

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
    stroke: { width: 2, colors: ["#111115"] },
  };

  const highRisk = engagementOpps.filter((o) => o.priority === "high").length;
  const storeNames = RUSTY_LOCATIONS.map((l) => l.name);

  // ── Shared section header style ────────────────────────────────────────────
  const sectionCard: React.CSSProperties = {
    background: "#0e0e13",
    border: "1px solid rgba(255,255,255,0.06)",
    borderRadius: 10,
  };

  return (
    <Fragment>
      <Seo title="Catering Dashboard" />

      {/* ── Page header ────────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 20,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h5
              style={{
                margin: 0,
                fontWeight: 700,
                color: "#e8eaf0",
                letterSpacing: "-0.3px",
                fontSize: "1.05rem",
              }}
            >
              Catering Dashboard
            </h5>
            {loading && <Spinner size="sm" variant="secondary" />}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginTop: 4,
            }}
          >
            <i
              className="ri-store-2-line"
              style={{ color: "#6b7280", fontSize: "0.75rem" }}
            />
            <span style={{ fontSize: "0.73rem", color: "#6b7280" }}>
              Rusty Taco · {validation.length} locations
            </span>
            {highRisk > 0 && (
              <Badge bg="danger" style={{ fontSize: "0.63rem" }}>
                {highRisk} at risk
              </Badge>
            )}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
          }}
        >
          {/* Time range */}
          {(["1M", "3M", "6M", "1Y"] as CateringTimeRange[]).map((r) => (
            <button
              key={r}
              onClick={() => setTimeRange(r)}
              style={{
                background:
                  timeRange === r ? "#6366f1" : "rgba(255,255,255,0.04)",
                border: `1px solid ${timeRange === r ? "#6366f1" : "rgba(255,255,255,0.08)"}`,
                color: timeRange === r ? "#fff" : "#9ca3af",
                borderRadius: 6,
                padding: "3px 11px",
                fontSize: "0.73rem",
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
              fontSize: "0.76rem",
              width: "auto",
            }}
          >
            <option value="all">All Customers</option>
            <option value="corporate">Corporate</option>
            <option value="individual">Individual</option>
          </Form.Select>
        </div>
      </div>

      {/* ── Tag filter pills ─────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
          marginBottom: 20,
        }}
      >
        <span style={{ fontSize: "0.69rem", color: "#6b7280" }}>Tags:</span>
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
            padding: "2px 10px",
            fontSize: "0.69rem",
            cursor: "pointer",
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
                padding: "2px 10px",
                fontSize: "0.69rem",
                cursor: "pointer",
                fontWeight: active ? 600 : 400,
              }}
            >
              {meta.label}
            </button>
          );
        })}
        {activeTags.length > 0 && (
          <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>
            · {filteredCustomers.length} customers
          </span>
        )}
      </div>

      {/* ── Error ──────────────────────────────────────────────────────────── */}
      {error && (
        <div
          style={{
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.25)",
            color: "#fca5a5",
            fontSize: "0.82rem",
            borderRadius: 8,
            padding: "10px 14px",
            marginBottom: 16,
          }}
        >
          <i className="ri-error-warning-line me-2" />
          {error}
        </div>
      )}

      {/* ── KPI tiles ──────────────────────────────────────────────────────── */}
      <Row className="g-2 mb-3">
        {displayKpis.slice(0, 6).map((kpi, i) => (
          <Col key={i} xs={6} sm={4} md={2}>
            <div style={{ ...sectionCard, padding: "14px 16px" }}>
              <div
                style={{
                  fontSize: "0.63rem",
                  color: "#6b7280",
                  textTransform: "uppercase",
                  letterSpacing: "0.07em",
                  marginBottom: 6,
                }}
              >
                {kpi.label}
              </div>
              <div
                style={{
                  fontSize: "1.3rem",
                  fontWeight: 700,
                  color: i === 5 && kpi.value > 0 ? "#ef4444" : "#e8eaf0",
                  lineHeight: 1,
                }}
              >
                {formatKPIValue(kpi.value, kpi.format)}
              </div>
            </div>
          </Col>
        ))}
      </Row>

      {/* ── Revenue flow ───────────────────────────────────────────────────── */}
      {flow && (
        <div style={{ marginBottom: 12 }}>
          <CateringFlowDiagram flow={flow} />
        </div>
      )}

      {/* ── Row A: Map | Customer Table ────────────────────────────────────── */}
      <Row className="g-3 mb-3">
        <Col xs={12} lg={5}>
          <div style={{ ...sectionCard }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "12px 16px",
                borderBottom: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <span
                style={{
                  fontSize: "0.76rem",
                  fontWeight: 600,
                  color: "#e8eaf0",
                }}
              >
                <i className="ri-map-2-line me-2 text-primary" />
                Store Locations
              </span>
              <Form.Select
                size="sm"
                value={selectedMapStore ?? ""}
                onChange={(e) => setSelectedMapStore(e.target.value || null)}
                style={{
                  background: "#1a1a20",
                  border: "1px solid rgba(255,255,255,0.08)",
                  color: "#e8eaf0",
                  fontSize: "0.73rem",
                  width: "auto",
                  maxWidth: 160,
                }}
              >
                <option value="">All stores</option>
                {storeNames.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Form.Select>
            </div>
            <div style={{ padding: 8 }}>
              <CateringMap
                validation={validation}
                deliveries={deliveries}
                selectedStore={selectedMapStore}
                onStoreSelect={setSelectedMapStore}
              />
            </div>
          </div>
        </Col>
        <Col xs={12} lg={7}>
          <CustomerLifecycleTable customers={filteredCustomers} />
        </Col>
      </Row>

      {/* ── Row B: Fee Breakdown | Validation ──────────────────────────────── */}
      <Row className="g-3 mb-3">
        <Col xs={12} lg={5}>
          <CateringFeeBreakdown fees={fees} />
        </Col>
        <Col xs={12} lg={7}>
          <CateringValidationPanel validation={validation} />
        </Col>
      </Row>

      {/* ── Bottom: Customer Mix + Cohort ──────────────────────────────────── */}
      <Row className="g-3 mb-3">
        <Col xs={12} lg={4}>
          <div style={{ ...sectionCard, overflow: "hidden" }}>
            <div
              style={{
                padding: "12px 16px",
                borderBottom: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <span
                style={{
                  fontSize: "0.76rem",
                  fontWeight: 600,
                  color: "#e8eaf0",
                }}
              >
                <i className="ri-donut-chart-line me-2 text-info" />
                Customer Mix
              </span>
              {(activeTags.length > 0 || customerType !== "all") && (
                <span
                  style={{
                    fontSize: "0.65rem",
                    color: "#6b7280",
                    marginLeft: 8,
                  }}
                >
                  filtered
                </span>
              )}
            </div>
            <div style={{ padding: 12 }}>
              <SpkApexcharts
                chartOptions={categoryChartOptions}
                chartSeries={Object.values(categoryCount)}
                type="donut"
                height={240}
              />
            </div>
          </div>
        </Col>
        <Col xs={12} lg={8}>
          <RetentionCohortChart cohorts={cohorts} />
        </Col>
      </Row>

      {/* ── Engagement Panel ────────────────────────────────────────────────── */}
      <Row className="g-3 mb-3">
        <Col xs={12}>
          <EngagementPanel opportunities={engagementOpps} />
        </Col>
      </Row>
    </Fragment>
  );
};

export default CateringDashboard;
