import dynamic from "next/dynamic";
import Link from "next/link";
import React, { Fragment, useMemo, useState } from "react";
import { Card, Col, Dropdown, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkDropdown from "@/shared/@spk-reusable-components/reusable-uielements/spk-dropdown";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import SpkTablescomponent from "@/shared/@spk-reusable-components/reusable-tables/tables-component";
import SpkFlatpickr from "@/shared/@spk-reusable-components/reusable-plugins/spk-flatpicker";

import { formatLocalYMD, shortMD } from "@/src/lib/dates/ymd";
import { money } from "@/src/lib/format/number";
import {
  useNetSales,
  type CardMode,
  type TableMode,
} from "../hooks/useNetSales";

const Spkapexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

// Default to yesterday (last full day of data)
function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}
const DEFAULT_AS_OF = yesterday();

export default function NetSalesDashboard() {
  const [tableMode, setTableMode] = useState<TableMode>("exact");
  const [cardMode, setCardMode] = useState<CardMode>("week");
  const [refreshKey, setRefreshKey] = useState(0);

  const [asOf, setAsOf] = useState<string>(DEFAULT_AS_OF);
  const assumedNote = useMemo(() => `Assuming today is ${asOf}`, [asOf]);

  const {
    stores,
    selectedStore,
    selectedStoreId,
    setSelectedStoreId,
    loading,
    err,
    curDaily,
    lyDaily,
    cardDay,
    cardTotals,
    tableRows,
  } = useNetSales({
    asOf,
    days: 7,
    tableMode,
    cardMode,
    refreshKey,
  });

  const cardSubtitle = useMemo(() => {
    if (cardMode === "week") return "This Week vs Same Week Last Year";
    return `Day: ${cardDay.label} (vs last year window)`;
  }, [cardMode, cardDay.label]);

  const tableModeLabel =
    tableMode === "exact"
      ? "Exact (same dates)"
      : "Comparative (match weekday)";
  const cardModeLabel =
    cardMode === "week" ? "Week comparison" : "Day comparison";

  // Flatpickr change handler (SpkFlatpickr wrappers vary; this is tolerant)
  const handleAsOfChange = (val: any) => {
    const d: Date | null = Array.isArray(val)
      ? val[0] instanceof Date
        ? val[0]
        : null
      : val instanceof Date
        ? val
        : null;
    if (!d) return;
    setAsOf(formatLocalYMD(d));
  };

  /** Chart */
  const chartOptions = useMemo(() => {
    const categories = curDaily.map((r) => shortMD(r.day));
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
  }, [curDaily]);

  const chartSeries = useMemo(() => {
    return [
      {
        name: "This Year (7 days)",
        data: curDaily.map((r) => Number(r.net_sales ?? 0)),
      },
      {
        name: "Last Year (same week)",
        data: lyDaily.map((r) => Number(r.net_sales ?? 0)),
      },
    ];
  }, [curDaily, lyDaily]);

  return (
    <Fragment>
      <Seo title="Dashboards-Net Sales" />

      {/* Header */}
      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2">
        <div>
          <SpkBreadcrumb Customclass="mb-1">
            <li className="breadcrumb-item">
              <Link href="/app/analytics">Analytics</Link>
            </li>
            <li className="breadcrumb-item active" aria-current="page">
              Net Sales
            </li>
          </SpkBreadcrumb>

          <h1 className="page-title fw-medium fs-18 mb-0">Net Sales</h1>

          <div className="mt-2 d-flex align-items-center gap-2 flex-wrap">
            <span className="badge bg-warning-transparent">{assumedNote}</span>
            <span className="badge bg-light text-muted">{cardSubtitle}</span>
          </div>
        </div>

        {/* Controls */}
        <div className="d-flex align-items-center gap-2 flex-wrap">
          {/* As-of picker */}
          <div className="form-group">
            <div className="input-group">
              <div className="input-group-text bg-white border">
                <i className="ri-calendar-line"></i>
              </div>

              <SpkFlatpickr
                key={asOf}
                inputClass="form-control"
                options={{
                  mode: "single",
                  dateFormat: "Y-m-d",
                  defaultDate: asOf,
                  maxDate: formatLocalYMD(new Date()),
                  allowInput: true,
                }}
                onfunChange={handleAsOfChange}
                placeholder={asOf}
              />

              <SpkButton
                Buttonvariant="light"
                Customclass="btn btn-light"
                onClickfunc={() => setAsOf(yesterday())}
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

          {/* Card mode toggle */}
          <SpkDropdown
            toggleas="a"
            Customtoggleclass="btn btn-light text-muted"
            Toggletext={`Cards: ${cardModeLabel}`}
          >
            <Dropdown.Item
              href="#!"
              onClick={(e) => {
                e.preventDefault();
                setCardMode("week");
              }}
            >
              Week comparison
            </Dropdown.Item>
            <Dropdown.Item
              href="#!"
              onClick={(e) => {
                e.preventDefault();
                setCardMode("day");
              }}
            >
              Day comparison (last day in window)
            </Dropdown.Item>
          </SpkDropdown>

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
            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">
                        Net Sales (
                        {cardMode === "week" ? "This Week" : "This Day"})
                      </span>
                      <h5 className="mb-0 fw-medium">
                        {money(cardTotals.curNet)}
                      </h5>
                      <span className="text-muted fs-11">
                        {selectedStore?.name}
                      </span>
                    </div>
                    <div className="avatar avatar-md bg-primary-transparent">
                      <i className="ti ti-cash fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">
                    {loading ? "Loading…" : "Live"}
                  </span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">
                        Net Sales (
                        {cardMode === "week"
                          ? "Last Year Same Week"
                          : "Last Year Day"}
                        )
                      </span>
                      <h5 className="mb-0 fw-medium">
                        {money(cardTotals.lyNet)}
                      </h5>
                      <span className="text-muted fs-11">YoY benchmark</span>
                    </div>
                    <div className="avatar avatar-md bg-secondary-transparent">
                      <i className="ti ti-calendar-stats fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">Live</span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">
                        Δ Net Sales (YoY)
                      </span>
                      <h5 className="mb-0 fw-medium">
                        {money(cardTotals.deltaNet)}
                      </h5>
                      <span className="text-muted fs-11">
                        {cardTotals.netPct === null
                          ? "—"
                          : `${cardTotals.netPct.toFixed(1)}%`}
                      </span>
                    </div>
                    <div className="avatar avatar-md bg-success-transparent">
                      <i className="ti ti-trending-up fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">Change vs last year</span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">
                        Total Orders (
                        {cardMode === "week" ? "This Week" : "This Day"})
                      </span>
                      <h5 className="mb-0 fw-medium">
                        {Math.round(cardTotals.curOrders).toLocaleString()}
                      </h5>
                      <span className="text-muted fs-11">
                        Last year:{" "}
                        {Math.round(cardTotals.lyOrders).toLocaleString()}
                      </span>
                    </div>
                    <div className="avatar avatar-md bg-warning-transparent">
                      <i className="ti ti-receipt-2 fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">
                    From daily_store_metrics.orders_count
                  </span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={12}>
              <Card className="custom-card">
                <Card.Header className="justify-content-between">
                  <Card.Title>
                    Net Sales — This Week vs Same Week Last Year
                  </Card.Title>
                </Card.Header>
                <Card.Body>
                  <div id="net-sales-graph">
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
                    <Card.Title className="mb-0">Daily Comparison</Card.Title>
                    <span className="badge bg-light text-muted">
                      {tableModeLabel}
                    </span>
                  </div>

                  <div className="d-flex align-items-center gap-2">
                    <SpkDropdown
                      toggleas="a"
                      Customtoggleclass="btn btn-sm btn-light text-muted"
                      Toggletext="Table Mode"
                    >
                      <Dropdown.Item
                        href="#!"
                        onClick={(e) => {
                          e.preventDefault();
                          setTableMode("exact");
                        }}
                      >
                        Exact (same dates)
                      </Dropdown.Item>
                      <Dropdown.Item
                        href="#!"
                        onClick={(e) => {
                          e.preventDefault();
                          setTableMode("comparative");
                        }}
                      >
                        Comparative (match weekday)
                      </Dropdown.Item>
                    </SpkDropdown>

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
                        { title: "This Year — Day" },
                        { title: "This Year — Date" },
                        { title: "This Year — Net Sales" },
                        { title: "Last Year — Day" },
                        { title: "Last Year — Date" },
                        { title: "Last Year — Net Sales" },
                        { title: "Δ" },
                        { title: "%" },
                      ]}
                    >
                      {tableRows.map((r) => (
                        <tr key={`${r.curDayName}-${r.curDate}-${r.lyDate}`}>
                          <td className="text-muted">{r.curDayName}</td>
                          <td className="fw-medium">{r.curDate}</td>
                          <td>{money(r.curNet)}</td>

                          <td className="text-muted">{r.lyDayName}</td>
                          <td className="fw-medium">{r.lyDate}</td>
                          <td>{money(r.lyNet)}</td>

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
