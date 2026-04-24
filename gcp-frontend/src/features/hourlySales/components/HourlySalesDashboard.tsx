import dynamic from "next/dynamic";
import Link from "next/link";
import React, { Fragment, useMemo, useState } from "react";
import { Card, Col, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkDropdown from "@/shared/@spk-reusable-components/reusable-uielements/spk-dropdown";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import SpkTablescomponent from "@/shared/@spk-reusable-components/reusable-tables/tables-component";
import SpkFlatpickr from "@/shared/@spk-reusable-components/reusable-plugins/spk-flatpicker";

import { formatLocalYMD } from "@/src/lib/dates/ymd";
import { money } from "@/src/lib/format/number";
import { useHourlySales } from "../hooks/useHourlySales";

const Spkapexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

// Default to last 7 days ending yesterday
function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}
function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}
const DEFAULT_END = yesterday();
const DEFAULT_START = daysAgo(7);

export default function HourlySalesDashboard() {
  const [refreshKey, setRefreshKey] = useState(0);

  const [start, setStart] = useState<string>(DEFAULT_START);
  const [end, setEnd] = useState<string>(DEFAULT_END);

  const rangeNote = useMemo(() => `Range: ${start} → ${end}`, [start, end]);

  const {
    stores,
    selectedStore,
    selectedStoreId,
    setSelectedStoreId,
    loading,
    err,
    cardTotals,
    tableRows,
    days,
    daysInfo,
  } = useHourlySales({
    start,
    end,
    refreshKey,
  });

  const rangeSubtitle = useMemo(() => {
    if (!daysInfo) return `Avg per hour across ${days} day(s)`;
    if (daysInfo.capped) {
      return `Showing avg per hour across last ${daysInfo.requestedDays} day(s) (range is ${daysInfo.selectedDays} days; capped at 60)`;
    }
    return `Avg per hour across ${daysInfo.selectedDays} day(s)`;
  }, [days, daysInfo]);

  // Flatpickr range change handler
  const handleRangeChange = (val: any) => {
    const d0: Date | null =
      Array.isArray(val) && val[0] instanceof Date ? val[0] : null;
    const d1: Date | null =
      Array.isArray(val) && val[1] instanceof Date ? val[1] : null;
    if (!d0 || !d1) return;

    const s = formatLocalYMD(d0);
    const e = formatLocalYMD(d1);

    // Ensure start <= end
    if (s <= e) {
      setStart(s);
      setEnd(e);
    } else {
      setStart(e);
      setEnd(s);
    }
  };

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
          {/* Range picker */}
          <div className="form-group">
            <div className="input-group">
              <div className="input-group-text bg-white border">
                <i className="ri-calendar-line"></i>
              </div>

              <SpkFlatpickr
                key={`${start}:${end}`}
                inputClass="form-control"
                options={{
                  mode: "range",
                  dateFormat: "Y-m-d",
                  defaultDate: [start, end],
                  maxDate: formatLocalYMD(new Date()),
                  allowInput: true,
                }}
                onfunChange={handleRangeChange}
                placeholder={`${start} to ${end}`}
              />

              <SpkButton
                Buttonvariant="light"
                Customclass="btn btn-light"
                onClickfunc={() => {
                  setStart(daysAgo(7));
                  setEnd(yesterday());
                }}
              >
                Reset
              </SpkButton>
            </div>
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
