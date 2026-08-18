import dynamic from "next/dynamic";
import Link from "next/link";
import React, { Fragment, useEffect, useMemo, useState } from "react";
import { Card, Col, Form, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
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

function defaultAsOfYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return formatLocalYMD(d);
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
    fetchAccessibleAnalyticsBrands()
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

  const rangeNote = useMemo(() => {
    const start = dash?.range?.start;
    const end = dash?.range?.end;
    if (!start || !end) return `Range: ${asOf} → ${asOf}`;
    return `Range: ${start} → ${end}`;
  }, [dash, asOf]);

  const rangeSubtitle = useMemo(() => {
    return `Avg per hour across ${days} day(s) · ${period} vs LY`;
  }, [days, period]);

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

      {/* Header */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2">
        <div>
          <SpkBreadcrumb Customclass="mb-1">
            <li className="breadcrumb-item">
              <Link href="/app/analytics">Analytics</Link>
            </li>
            <li className="breadcrumb-item active" aria-current="page">
              Hourly Sales
            </li>
          </SpkBreadcrumb>

          <h1 className="page-title fw-medium fs-18 mb-0">Hourly Sales</h1>

          <div className="mt-2 d-flex align-items-center gap-2 flex-wrap">
            <span className="badge bg-warning-transparent">{rangeNote}</span>
            <span className="badge bg-light text-muted">{rangeSubtitle}</span>
          </div>
        </div>

        {/* Controls */}
        <div className="d-flex align-items-center gap-2 flex-wrap">
          {brands.length > 1 ? (
            <Form.Select
              aria-label="Brand"
              value={brand ?? ""}
              onChange={(event) => {
                const next = event.target.value as AnalyticsBrand;
                setSelectedStoreId("ALL");
                setBrand(next);
                setSelectedBrand(next);
              }}
              style={{ minWidth: 180 }}
            >
              {brands.map((option) => (
                <option key={option} value={option}>
                  {analyticsBrandLabel(option)}
                </option>
              ))}
            </Form.Select>
          ) : null}

          <div className="d-flex align-items-center gap-2">
            <label className="text-muted fs-12 mb-0" htmlFor="hourly-as-of">
              As of
            </label>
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
              style={{ minWidth: 168 }}
            />
            <SpkButton
              Buttonvariant="light"
              Customclass="btn btn-light"
              onClickfunc={() => setAsOf(defaultAsOfYmd())}
            >
              Reset
            </SpkButton>
          </div>

          <div className="btn-group" role="group" aria-label="Hourly period">
            {PERIOD_OPTIONS.map((p) => (
              <button
                key={p}
                type="button"
                className={`btn ${period === p ? "btn-primary" : "btn-light"}`}
                onClick={() => setPeriod(p)}
              >
                {p}
              </button>
            ))}
          </div>

          {/* Store selector */}
          <div className="form-group">
            <select
              className="form-select"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
              style={{ minWidth: 260 }}
              disabled={stores.length === 0}
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <SpkButton
            Buttonvariant="white"
            Customclass="d-flex align-items-center"
            onClickfunc={() => setRefreshKey((k) => k + 1)}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </SpkButton>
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
                <Card.Body>
                  <div id="hourly-sales-graph">
                    <Spkapexcharts
                      chartOptions={chartOptions}
                      chartSeries={chartSeries}
                      type="line"
                      width={"100%"}
                      height={315}
                    />
                  </div>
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

                <Card.Body className="p-0">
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
                      {tableRows.map((r) => (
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
    </Fragment>
  );
}
