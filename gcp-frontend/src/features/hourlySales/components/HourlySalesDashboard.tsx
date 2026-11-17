import dynamic from "next/dynamic";
import Link from "next/link";
import React, { Fragment, useEffect, useMemo, useState } from "react";
import { Card, Col, Form, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkTablescomponent from "@/shared/@spk-reusable-components/reusable-tables/tables-component";

import { formatLocalYMD } from "@/src/lib/dates/ymd";
import { money } from "@/src/lib/format/number";
import { useHourlySales } from "../hooks/useHourlySales";
import type { HourlyPeriod } from "../api/types";
import {
  analyticsBrandLabel,
  fetchAccessibleAnalyticsBrands,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import {
  getSelectedBrand,
  setSelectedBrand,
} from "@/src/lib/auth/brandSelection";

const Spkapexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

const PERIOD_OPTIONS: HourlyPeriod[] = ["WTD", "PTD", "QTD", "YTD"];
const DUNN_MIN_DATE = "2025-01-01";
const HOURLY_SKELETON_ROWS = Array.from({ length: 24 }, (_, index) => index);
const CHART_SKELETON_HEIGHTS = [
  4, 4, 5, 6, 8, 16, 34, 57, 74, 83, 78, 66, 54, 42, 34, 25, 16, 9, 5, 4, 6, 9,
  6, 4,
];

function defaultAsOfYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return formatLocalYMD(d);
}

function formatDisplayDate(ymd: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${ymd}T00:00:00.000Z`));
}

export default function HourlySalesDashboard() {
  const [brands, setBrands] = useState<AnalyticsBrand[]>([]);
  const [brand, setBrand] = useState<AnalyticsBrand | null>(null);
  const [brandError, setBrandError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [asOf, setAsOf] = useState<string>(defaultAsOfYmd);
  const [period, setPeriod] = useState<HourlyPeriod>("PTD");
  const maxAsOf = defaultAsOfYmd();

  useEffect(() => {
    let cancelled = false;
    fetchAccessibleAnalyticsBrands("hourly-sales")
      .then((accessible) => {
        if (cancelled) return;
        setBrands(accessible);
        const saved = getSelectedBrand();
        const initial = accessible.includes(saved as AnalyticsBrand)
          ? (saved as AnalyticsBrand)
          : accessible.includes("rusty_taco")
            ? "rusty_taco"
            : (accessible[0] ?? null);
        setBrand(initial);
        if (initial) setSelectedBrand(initial);
        if (!initial) {
          setBrandError("No supported analytics brand is available.");
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setBrandError(
            error instanceof Error ? error.message : "Failed to load brands",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (brand === "dunn_brothers" && asOf < DUNN_MIN_DATE) {
      setAsOf(DUNN_MIN_DATE);
    }
  }, [asOf, brand]);

  const {
    stores,
    selectedStoreId,
    setSelectedStoreId,
    loading,
    err,
    dash,
    tableRows,
    days,
  } = useHourlySales({
    brand,
    asOf,
    period,
    refreshKey,
  });

  const rangeLabel = useMemo(() => {
    const start = dash?.range?.start;
    const end = dash?.range?.end;
    if (!start || !end) return formatDisplayDate(asOf);
    return `${formatDisplayDate(start)} – ${formatDisplayDate(end)}`;
  }, [dash, asOf]);

  const dayCountLabel = useMemo(() => {
    return `${days} ${days === 1 ? "day" : "days"} averaged`;
  }, [days]);

  /** Chart */
  const chartOptions = useMemo(() => {
    const categories = tableRows.map((r) => r.hourLabel);
    return {
      chart: { type: "line", toolbar: { show: false } },
      stroke: { width: 3, curve: "smooth" },
      dataLabels: { enabled: false },
      xaxis: { categories },
      yaxis: { labels: { formatter: (val: number) => `$${Math.round(val)}` } },
      legend: { position: "top" },
      grid: { strokeDashArray: 4 },
      tooltip: { y: { formatter: (val: number) => money(val) } },
    };
  }, [tableRows]);

  const chartSeries = useMemo(() => {
    return [
      {
        name: "This Year (avg/day)",
        data: tableRows.map((r) => r.curSales),
      },
      {
        name: "Last Year (avg/day)",
        data: tableRows.map((r) => r.lySales),
      },
    ];
  }, [tableRows]);

  return (
    <Fragment>
      <Seo title="Dashboards-Hourly Sales" />

      <div className="hourly-sales-header">
        <div className="hourly-sales-header__title-row">
          <div>
            <SpkBreadcrumb Customclass="mb-1">
              <li className="breadcrumb-item">
                <Link href="/app/analytics">Analytics</Link>
              </li>
              <li className="breadcrumb-item active" aria-current="page">
                Hourly Sales
              </li>
            </SpkBreadcrumb>

            <h1 className="page-title fw-semibold fs-20 mb-0">Hourly Sales</h1>
          </div>

          <div
            className="hourly-sales-header__context"
            aria-label="Selected period"
          >
            <span>
              <i className="ri-calendar-line" aria-hidden="true" />
              {rangeLabel}
            </span>
            <span>
              <i className="ri-time-line" aria-hidden="true" />
              {dayCountLabel}
            </span>
            <span>{period} vs last year</span>
          </div>
        </div>

        <div className="hourly-sales-toolbar" aria-label="Hourly sales filters">
          {brands.length > 1 ? (
            <div className="hourly-sales-toolbar__field hourly-sales-toolbar__field--brand">
              <Form.Label htmlFor="hourly-brand">Brand</Form.Label>
              <Form.Select
                id="hourly-brand"
                aria-label="Brand"
                value={brand ?? ""}
                onChange={(event) => {
                  const next = event.target.value as AnalyticsBrand;
                  if (!brands.includes(next)) return;
                  setSelectedStoreId("ALL");
                  setBrand(next);
                  setSelectedBrand(next);
                }}
              >
                {brands.map((option) => (
                  <option key={option} value={option}>
                    {analyticsBrandLabel(option)}
                  </option>
                ))}
              </Form.Select>
            </div>
          ) : null}

          <div className="hourly-sales-toolbar__field hourly-sales-toolbar__field--date">
            <Form.Label htmlFor="hourly-as-of">As of date</Form.Label>
            <input
              id="hourly-as-of"
              type="date"
              className="form-control"
              value={asOf}
              min={brand === "dunn_brothers" ? DUNN_MIN_DATE : undefined}
              max={maxAsOf}
              onChange={(e) => {
                const next = e.target.value;
                if (/^\d{4}-\d{2}-\d{2}$/.test(next)) setAsOf(next);
              }}
            />
          </div>

          <div className="hourly-sales-toolbar__field hourly-sales-toolbar__field--period">
            <Form.Label>Period</Form.Label>
            <div className="btn-group" role="group" aria-label="Hourly period">
              {PERIOD_OPTIONS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`btn ${period === p ? "btn-primary" : "btn-light"}`}
                  aria-pressed={period === p}
                  onClick={() => setPeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="hourly-sales-toolbar__field hourly-sales-toolbar__field--store">
            <Form.Label htmlFor="hourly-store">Store</Form.Label>
            <select
              id="hourly-store"
              className="form-select"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
              disabled={stores.length === 0}
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="hourly-sales-toolbar__actions">
            <button
              type="button"
              className="btn btn-light hourly-sales-toolbar__icon-button"
              aria-label="Reset date"
              title="Reset date"
              onClick={() => setAsOf(defaultAsOfYmd())}
            >
              <i className="ri-restart-line" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-primary hourly-sales-toolbar__refresh"
              disabled={loading}
              onClick={() => setRefreshKey((k) => k + 1)}
            >
              <i
                className={loading ? "ri-loader-4-line" : "ri-refresh-line"}
                aria-hidden="true"
              />
              {loading ? "Refreshing" : "Refresh"}
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <Row>
        <Col xl={12}>
          {err ? (
            <div className="mb-3">
              <span className="badge bg-danger-transparent">{err}</span>
            </div>
          ) : null}
          {brandError ? (
            <div className="mb-3">
              <span className="badge bg-danger-transparent">{brandError}</span>
            </div>
          ) : null}

          <Row>
            <Col xxl={12}>
              <Card className="custom-card">
                <Card.Header className="justify-content-between">
                  <Card.Title>Hourly Sales (avg/day)</Card.Title>
                </Card.Header>
                <Card.Body aria-busy={loading}>
                  {loading ? (
                    <div
                      className="hourly-sales-chart-skeleton"
                      role="status"
                      aria-label="Loading hourly sales chart"
                    >
                      <div className="hourly-sales-chart-skeleton__status">
                        <i className="ri-loader-4-line" aria-hidden="true" />
                        <span>Updating hourly sales</span>
                      </div>
                      <div
                        className="hourly-sales-chart-skeleton__legend"
                        aria-hidden="true"
                      >
                        <span />
                        <span />
                      </div>
                      <div
                        className="hourly-sales-chart-skeleton__plot"
                        aria-hidden="true"
                      >
                        <div className="hourly-sales-chart-skeleton__grid">
                          {Array.from({ length: 5 }, (_, index) => (
                            <span key={index} />
                          ))}
                        </div>
                        <div className="hourly-sales-chart-skeleton__bars">
                          {CHART_SKELETON_HEIGHTS.map((height, index) => (
                            <span
                              key={index}
                              className="hourly-sales-skeleton"
                              style={{ height: `${height}%` }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div id="hourly-sales-graph">
                      <Spkapexcharts
                        chartOptions={chartOptions}
                        chartSeries={chartSeries}
                        type="line"
                        width={"100%"}
                        height={315}
                      />
                    </div>
                  )}
                </Card.Body>
              </Card>
            </Col>

            <Col xl={12}>
              <Card className="custom-card overflow-hidden">
                <Card.Header className="justify-content-between">
                  <div className="d-flex align-items-center gap-2 flex-wrap">
                    <Card.Title className="mb-0">
                      Hourly Comparison (avg/day)
                    </Card.Title>
                    <span className="badge bg-light text-muted">By hour</span>
                  </div>

                  <div className="d-flex align-items-center gap-2">
                    <span className="text-muted fs-12">
                      {loading ? "Loading…" : "Live"}
                    </span>
                  </div>
                </Card.Header>

                <Card.Body className="p-0" aria-busy={loading}>
                  <div className="table-responsive">
                    <SpkTablescomponent
                      tableClass="table text-nowrap"
                      header={[
                        { title: "Hour" },
                        { title: "This Year (avg/day)" },
                        { title: "Last Year (avg/day)" },
                        { title: "Δ" },
                        { title: "%" },
                      ]}
                    >
                      {loading
                        ? HOURLY_SKELETON_ROWS.map((row) => (
                            <tr
                              key={`hourly-skeleton-${row}`}
                              aria-hidden="true"
                            >
                              <td>
                                <span className="hourly-sales-skeleton hourly-sales-table-skeleton__hour" />
                              </td>
                              <td>
                                <span className="hourly-sales-skeleton hourly-sales-table-skeleton__value" />
                              </td>
                              <td>
                                <span className="hourly-sales-skeleton hourly-sales-table-skeleton__value" />
                              </td>
                              <td>
                                <span className="hourly-sales-skeleton hourly-sales-table-skeleton__delta" />
                              </td>
                              <td>
                                <span className="hourly-sales-skeleton hourly-sales-table-skeleton__percent" />
                              </td>
                            </tr>
                          ))
                        : tableRows.map((r) => (
                            <tr key={r.hourLabel}>
                              <td className="fw-medium">{r.hourLabel}</td>
                              <td>{money(r.curSales)}</td>
                              <td>{money(r.lySales)}</td>
                              <td>{money(r.delta)}</td>
                              <td>
                                {r.pct === null ? "—" : `${r.pct.toFixed(1)}%`}
                              </td>
                            </tr>
                          ))}
                    </SpkTablescomponent>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          </Row>
        </Col>
      </Row>

      <style jsx>{`
        .hourly-sales-header {
          margin-bottom: 1rem;
        }

        .hourly-sales-header__title-row {
          align-items: flex-end;
          display: flex;
          gap: 1.5rem;
          justify-content: space-between;
          margin-bottom: 0.85rem;
        }

        .hourly-sales-header__context {
          align-items: center;
          color: var(--text-muted);
          display: flex;
          flex-wrap: wrap;
          font-size: 0.75rem;
          gap: 0.55rem;
          justify-content: flex-end;
        }

        .hourly-sales-header__context span {
          align-items: center;
          display: inline-flex;
          gap: 0.32rem;
          white-space: nowrap;
        }

        .hourly-sales-header__context span + span::before {
          color: var(--text-muted);
          content: "•";
          margin-right: 0.2rem;
          opacity: 0.6;
        }

        .hourly-sales-toolbar {
          align-items: flex-end;
          background: var(--custom-white);
          border: 1px solid var(--default-border);
          border-radius: 6px;
          display: flex;
          gap: 0.75rem;
          padding: 0.75rem;
          width: 100%;
        }

        .hourly-sales-toolbar__field {
          display: flex;
          flex: 0 0 auto;
          flex-direction: column;
          gap: 0.32rem;
          min-width: 0;
        }

        .hourly-sales-toolbar__field :global(.form-label) {
          color: var(--text-muted);
          font-size: 0.68rem;
          font-weight: 600;
          letter-spacing: 0;
          line-height: 1;
          margin: 0;
        }

        .hourly-sales-toolbar__field--brand {
          width: 190px;
        }

        .hourly-sales-toolbar__field--date {
          width: 175px;
        }

        .hourly-sales-toolbar__field--period {
          width: 220px;
        }

        .hourly-sales-toolbar__field--store {
          flex: 1 1 260px;
          min-width: 220px;
        }

        .hourly-sales-toolbar__field :global(.form-select),
        .hourly-sales-toolbar__field :global(.form-control),
        .hourly-sales-toolbar__field > input {
          border-color: var(--input-border);
          border-radius: 4px;
          height: 38px;
          min-height: 38px;
        }

        .hourly-sales-toolbar__field--period :global(.btn-group) {
          display: flex;
          height: 38px;
          width: 100%;
        }

        .hourly-sales-toolbar__field--period :global(.btn) {
          align-items: center;
          display: inline-flex;
          flex: 1 1 0;
          font-size: 0.75rem;
          justify-content: center;
          padding: 0 0.55rem;
        }

        .hourly-sales-toolbar__actions {
          align-items: center;
          display: flex;
          flex: 0 0 auto;
          gap: 0.5rem;
        }

        .hourly-sales-toolbar__actions :global(.btn) {
          align-items: center;
          border-radius: 4px;
          display: inline-flex;
          height: 38px;
          justify-content: center;
        }

        .hourly-sales-toolbar__icon-button {
          padding: 0;
          width: 38px;
        }

        .hourly-sales-toolbar__refresh {
          gap: 0.4rem;
          min-width: 96px;
          padding-inline: 0.8rem;
        }

        .hourly-sales-toolbar__refresh :global(.ri-loader-4-line) {
          animation: hourlySalesSpin 0.8s linear infinite;
        }

        .hourly-sales-chart-skeleton {
          height: 315px;
          position: relative;
        }

        .hourly-sales-chart-skeleton__status {
          align-items: center;
          color: var(--text-muted);
          display: flex;
          font-size: 0.75rem;
          gap: 0.42rem;
          left: 0;
          position: absolute;
          top: 0;
        }

        .hourly-sales-chart-skeleton__status :global(.ri-loader-4-line) {
          animation: hourlySalesSpin 0.8s linear infinite;
          color: rgb(var(--primary-rgb));
          font-size: 1rem;
        }

        .hourly-sales-chart-skeleton__legend {
          display: flex;
          gap: 1rem;
          justify-content: center;
          padding-top: 0.2rem;
        }

        .hourly-sales-chart-skeleton__legend span {
          border-radius: 4px;
          display: block;
          height: 0.75rem;
          width: 7.5rem;
        }

        .hourly-sales-chart-skeleton__plot {
          bottom: 0;
          height: 260px;
          left: 0;
          overflow: hidden;
          position: absolute;
          right: 0;
        }

        .hourly-sales-chart-skeleton__grid {
          display: grid;
          grid-template-rows: repeat(5, 1fr);
          inset: 0 0 1rem;
          position: absolute;
        }

        .hourly-sales-chart-skeleton__grid span {
          border-top: 1px dashed var(--default-border);
          display: block;
          opacity: 0.7;
        }

        .hourly-sales-chart-skeleton__bars {
          align-items: end;
          bottom: 1rem;
          display: grid;
          gap: clamp(0.2rem, 0.65vw, 0.65rem);
          grid-template-columns: repeat(24, minmax(2px, 1fr));
          left: 0.5rem;
          position: absolute;
          right: 0.5rem;
          top: 0;
        }

        .hourly-sales-chart-skeleton__bars > span {
          border-radius: 3px 3px 0 0;
          min-height: 0.4rem;
          width: 100%;
        }

        .hourly-sales-skeleton,
        .hourly-sales-chart-skeleton__legend span {
          animation: hourlySalesShimmer 1.3s ease-in-out infinite;
          background: linear-gradient(
            90deg,
            rgba(var(--primary-rgb), 0.06),
            rgba(var(--primary-rgb), 0.17),
            rgba(var(--primary-rgb), 0.06)
          );
          background-size: 220% 100%;
        }

        .hourly-sales-table-skeleton__hour,
        .hourly-sales-table-skeleton__value,
        .hourly-sales-table-skeleton__delta,
        .hourly-sales-table-skeleton__percent {
          border-radius: 4px;
          display: block;
          height: 0.8rem;
        }

        .hourly-sales-table-skeleton__hour {
          width: 2.8rem;
        }

        .hourly-sales-table-skeleton__value {
          width: 5.75rem;
        }

        .hourly-sales-table-skeleton__delta {
          width: 4.75rem;
        }

        .hourly-sales-table-skeleton__percent {
          width: 3.4rem;
        }

        @keyframes hourlySalesSpin {
          to {
            transform: rotate(360deg);
          }
        }

        @keyframes hourlySalesShimmer {
          0% {
            background-position: 120% 0;
          }
          100% {
            background-position: -120% 0;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .hourly-sales-skeleton,
          .hourly-sales-chart-skeleton__legend span,
          .hourly-sales-chart-skeleton__status :global(.ri-loader-4-line),
          .hourly-sales-toolbar__refresh :global(.ri-loader-4-line) {
            animation: none;
          }
        }

        @media (max-width: 1199.98px) {
          .hourly-sales-toolbar {
            flex-wrap: wrap;
          }

          .hourly-sales-toolbar__field--store {
            min-width: 260px;
          }
        }

        @media (max-width: 767.98px) {
          .hourly-sales-header__title-row {
            align-items: flex-start;
            flex-direction: column;
            gap: 0.55rem;
          }

          .hourly-sales-header__context {
            justify-content: flex-start;
          }

          .hourly-sales-toolbar__field,
          .hourly-sales-toolbar__field--brand,
          .hourly-sales-toolbar__field--date,
          .hourly-sales-toolbar__field--period,
          .hourly-sales-toolbar__field--store {
            flex-basis: 100%;
            min-width: 0;
            width: 100%;
          }

          .hourly-sales-toolbar__actions {
            justify-content: flex-end;
            width: 100%;
          }
        }
      `}</style>
    </Fragment>
  );
}
