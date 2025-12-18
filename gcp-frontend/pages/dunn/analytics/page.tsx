const Spkapexcharts = dynamic(() => import('@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts'), { ssr: false });
import Spkcardscomponent from "@/shared/@spk-reusable-components/reusable-dashboards/spk-cards";
import SpkCountrycard from "@/shared/@spk-reusable-components/reusable-dashboards/spk-countrycard";
import SpkActivityCard from "@/shared/@spk-reusable-components/reusable-dashboards/spk-recentacticvecard";
import SpkFlatpickr from "@/shared/@spk-reusable-components/reusable-plugins/spk-flatpicker";
import SpkDropdown from "@/shared/@spk-reusable-components/reusable-uielements/spk-dropdown";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkBadge from "@/shared/@spk-reusable-components/reusable-uielements/spk-badge";
import SpkTablescomponent from "@/shared/@spk-reusable-components/reusable-tables/tables-component";
import {
  Cardsdata,
  Countrydata,
  Graph2options,
  Graph2series,
  Graph3options,
  Graph3series,
  Graph4options,
  Graph4series,
  Graph5options,
  Graph5series,
  Graphoptions,
  Graphseries,
  Latestdata,
  Overoptions,
  Overseries,
  Recentorders,
  Saleoptions,
  Saleseries,
  Sellingdata,
  Staticoptions,
  Staticseries,
  activityData
} from "@/shared/data/dashboard/salesdata";
import Seo from "@/shared/layouts-components/seo/seo";
import dynamic from "next/dynamic";
import Link from "next/link";
import React, { Fragment, useEffect, useMemo, useState } from "react";
import { Card, Col, Dropdown, ProgressBar, Row } from "react-bootstrap";

/** -----------------------------
 *  Dunn: placeholder store + data (backend-ready)
 *  ----------------------------- */
type DunnStore = { id: string; name: string };
type DayPoint = { date: string; netSales: number };

async function fetchDunnStores(): Promise<DunnStore[]> {
  // TODO: replace with backend:
  // const res = await fetch("/api/dunn/stores"); return await res.json();
  return [
    { id: "ALL", name: "All Stores" },
    { id: "217", name: "217 Burlington" },
    { id: "051", name: "051 Stillwater" },
    { id: "023", name: "023 Elk River" },
    { id: "186", name: "186 Bettendorf" },
  ];
}

async function fetchNetSalesLast7Days(storeId: string): Promise<DayPoint[]> {
  // TODO: replace with backend:
  // const res = await fetch(`/api/dunn/net-sales?storeId=${storeId}&days=7`);
  // return await res.json();

  const days = lastNDaysYMD(7);
  return days.map((d, i) => ({ date: d, netSales: mockNetSales(`${storeId}:cur`, i) }));
}

async function fetchNetSalesSameWeekLastYear(storeId: string): Promise<DayPoint[]> {
  // TODO: replace with backend:
  // const res = await fetch(`/api/dunn/net-sales?storeId=${storeId}&days=7&compare=lastYearSameWeek`);
  // return await res.json();

  const cur = lastNDaysYMD(7);
  const ly = cur.map((d) => shiftYMDByYears(d, -1));
  return ly.map((d, i) => ({ date: d, netSales: mockNetSales(`${storeId}:ly`, i) }));
}

/** helpers */
function lastNDaysYMD(n: number): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    out.push(toYMD(d));
  }
  return out;
}
function toYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function fromYMD(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}
function shiftYMDByYears(ymd: string, yearsDelta: number): string {
  const d = fromYMD(ymd);
  d.setFullYear(d.getFullYear() + yearsDelta);
  return toYMD(d);
}
function sum(nums: number[]) {
  return nums.reduce((a, b) => a + b, 0);
}
function money(x: number) {
  const sign = x < 0 ? "-" : "";
  const v = Math.abs(x);
  return `${sign}$${v.toFixed(2)}`;
}
function shortMD(ymd: string) {
  // YYYY-MM-DD -> MM/DD
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[1]}/${parts[2]}`;
}
// deterministic mock
function hashToUnit(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}
function mockNetSales(seed: string, idx: number): number {
  const base = hashToUnit(seed) * 900 + 300; // 300..1200
  const wave = Math.sin((idx + 1) * 1.05) * 140;
  const noise = (hashToUnit(`${seed}:${idx}`) - 0.5) * 90;
  return Math.max(0, Math.round((base + wave + noise) * 100) / 100);
}

const Sales = () => {
  const [_startDate, setStartDate] = useState(new Date());
  const handleDateChange = (date: Date | null) => {
    if (date) setStartDate(date);
  };

  const [data, allData] = useState(Recentorders);
  const handleRemove = (id: number) => {
    const list = data.filter((idx) => idx.id !== id);
    allData(list);
  };

  /** Dunn state */
  const [stores, setStores] = useState<DunnStore[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [loadingDunn, setLoadingDunn] = useState(false);
  const [dunnCur, setDunnCur] = useState<DayPoint[]>([]);
  const [dunnLy, setDunnLy] = useState<DayPoint[]>([]);

  const selectedStore = useMemo(
    () => stores.find((s) => s.id === selectedStoreId) ?? { id: selectedStoreId, name: selectedStoreId },
    [stores, selectedStoreId]
  );

  useEffect(() => {
    (async () => {
      const s = await fetchDunnStores();
      setStores(s);
      setSelectedStoreId(s[0]?.id ?? "ALL");
    })();
  }, []);

  useEffect(() => {
    (async () => {
      setLoadingDunn(true);
      try {
        const [cur, ly] = await Promise.all([
          fetchNetSalesLast7Days(selectedStoreId),
          fetchNetSalesSameWeekLastYear(selectedStoreId),
        ]);
        setDunnCur(cur);
        setDunnLy(ly);
      } finally {
        setLoadingDunn(false);
      }
    })();
  }, [selectedStoreId]);

  const dunnSummary = useMemo(() => {
    const curTotal = sum(dunnCur.map((p) => p.netSales));
    const lyTotal = sum(dunnLy.map((p) => p.netSales));
    const delta = curTotal - lyTotal;
    const pct = lyTotal === 0 ? null : (delta / lyTotal) * 100;
    return { curTotal, lyTotal, delta, pct };
  }, [dunnCur, dunnLy]);

  /** Apex chart for Dunn (space for graph now, data mocked until backend) */
  const dunnChartOptions = useMemo(() => {
    const categories = dunnCur.map((p) => shortMD(p.date));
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
  }, [dunnCur]);

  const dunnChartSeries = useMemo(() => {
    return [
      { name: "Last 7 Days", data: dunnCur.map((p) => p.netSales) },
      { name: "Last Year Same Week", data: dunnLy.map((p) => p.netSales) },
    ];
  }, [dunnCur, dunnLy]);

  return (
    <Fragment>
      <Seo title="Dashboards-Sales" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2">
        <div>
          <SpkBreadcrumb Customclass="mb-1">
            <li className="breadcrumb-item">
              <Link href="#!">Dashboards</Link>
            </li>
            <li className="breadcrumb-item active" aria-current="page">
              Sales
            </li>
          </SpkBreadcrumb>
          <h1 className="page-title fw-medium fs-18 mb-0">Sales Dashboard</h1>
        </div>

        <div className="d-flex sales-picker align-items-center gap-2 flex-wrap">
          {/* Store selector (placeholder but backend-ready) */}
          <div className="form-group">
            <select
              className="form-select"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
              style={{ minWidth: 220 }}
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  Dunn — {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <div className="input-group">
              <div className="input-group-text bg-white border">
                {" "}
                <i className="ri-calendar-line"></i>{" "}
              </div>
              <SpkFlatpickr
                inputClass="form-control"
                options={{ mode: "range", dateFormat: "Y-m-d" }}
                onfunChange={handleDateChange}
                placeholder={["2016-10-10", "2016-10-20"]}
              />
            </div>
          </div>

          <div className="btn-list">
            <SpkButton Buttonvariant="white">
              <i className="ri-filter-3-line align-middle me-1 lh-1"></i> Filter
            </SpkButton>
            <SpkButton Buttonvariant="primary" Customclass="me-0">
              <i className="ri-share-forward-line me-1"></i> Share
            </SpkButton>
          </div>
        </div>
      </div>
      {/* <!-- End::page-header --> */}

      {/* <!-- Start:: row-1 --> */}
      <Row>
        <Col xl={12}>
          <Row>
            {/* Replace the generic Cardsdata cards with Dunn weekly cards */}
            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">Net Sales (Last 7 Days)</span>
                      <h5 className="mb-0 fw-medium">{money(dunnSummary.curTotal)}</h5>
                      <span className="text-muted fs-11">{selectedStore?.name}</span>
                    </div>
                    <div className="avatar avatar-md bg-primary-transparent">
                      <i className="ti ti-cash fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">
                    {loadingDunn ? "Loading…" : "Mocked until backend is ready"}
                  </span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">Last Year (Same Week)</span>
                      <h5 className="mb-0 fw-medium">{money(dunnSummary.lyTotal)}</h5>
                      <span className="text-muted fs-11">Same 7 dates -1 year</span>
                    </div>
                    <div className="avatar avatar-md bg-secondary-transparent">
                      <i className="ti ti-calendar-stats fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">Benchmark</span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">Δ vs Last Year</span>
                      <h5 className="mb-0 fw-medium">{money(dunnSummary.delta)}</h5>
                      <span className="text-muted fs-11">
                        {dunnSummary.pct === null ? "—" : `${dunnSummary.pct.toFixed(1)}%`}
                      </span>
                    </div>
                    <div className="avatar avatar-md bg-success-transparent">
                      <i className="ti ti-trending-up fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">Change</span>
                </Card.Body>
              </Card>
            </Col>

            <Col xxl={3} xl={6}>
              <Card className="custom-card overflow-hidden main-content-card">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div>
                      <span className="d-block mb-1 text-muted">Store</span>
                      <h6 className="mb-0 fw-medium">{selectedStore?.name ?? "—"}</h6>
                      <span className="text-muted fs-11">Dunn Brothers</span>
                    </div>
                    <div className="avatar avatar-md bg-warning-transparent">
                      <i className="ti ti-building-store fs-5"></i>
                    </div>
                  </div>
                  <span className="text-muted fs-12">Selection drives metrics</span>
                </Card.Body>
              </Card>
            </Col>

            {/* Replace Sales Overview graph with Dunn net sales graph (space for graphs is here) */}
            <Col xxl={8} xl={6}>
              <Card className="custom-card">
                <Card.Header className="justify-content-between">
                  <Card.Title>Net Sales — Last 7 Days vs Last Year Same Week</Card.Title>
                  <SpkDropdown toggleas="a" Customtoggleclass="btn btn-sm btn-light text-muted" Toggletext="View">
                    <Dropdown.Item href="#!">Last 7 Days</Dropdown.Item>
                    <Dropdown.Item href="#!">This Week</Dropdown.Item>
                    <Dropdown.Item href="#!">Last Week</Dropdown.Item>
                  </SpkDropdown>
                </Card.Header>
                <Card.Body>
                  <div id="dunn-net-sales-graph">
                    <Spkapexcharts
                      chartOptions={dunnChartOptions}
                      chartSeries={dunnChartSeries}
                      type="line"
                      width={"100%"}
                      height={315}
                    />
                  </div>
                </Card.Body>
              </Card>
            </Col>

            {/* Keep your existing Order Statistics card */}
            <Col xxl={4} xl={6}>
              <Card className="custom-card overflow-hidden">
                <Card.Header className="pb-0 justify-content-between">
                  <Card.Title>Order Statistics</Card.Title>
                  <SpkDropdown
                    toggleas="a"
                    Navigate="#!"
                    Customtoggleclass="btn btn-light btn-icons btn-sm text-muted no-caret"
                    IconClass="fe fe-more-vertical"
                    Icon={true}
                  >
                    <Dropdown.Item className="border-bottom" href="#!">
                      Today
                    </Dropdown.Item>
                    <Dropdown.Item className="border-bottom" href="#!">
                      This Week
                    </Dropdown.Item>
                    <Dropdown.Item href="#!">Last Week</Dropdown.Item>
                  </SpkDropdown>
                </Card.Header>
                <Card.Body className="pt-4 px-3">
                  <div className="d-flex gap-3 mb-3 flex-wrap">
                    <div className="avatar avatar-md bg-primary-transparent">
                      <i className="ti ti-trending-up fs-5"></i>
                    </div>
                    <div className="flex-fill d-flex align-items-start justify-content-between">
                      <div>
                        <span className="fs-11 mb-1 d-block fw-medium">TOTAL ORDERS</span>
                        <div className="d-flex align-items-center justify-content-between">
                          <h4 className="mb-0 d-flex align-items-center">
                            3,736
                            <span className="text-success fs-12 ms-2 op-1">
                              <i className="ti ti-trending-up align-middle me-1"></i>0.57%
                            </span>
                          </h4>
                        </div>
                      </div>
                      <Link href="#!" className="text-success fs-12 text-decoration-underline">
                        Earnings ?
                      </Link>
                    </div>
                  </div>
                  <div id="orders" className="my-2">
                    <Spkapexcharts chartOptions={Staticoptions} chartSeries={Staticseries} type="donut" width={"100%"} height={175} />
                  </div>
                </Card.Body>
                <div className="card-footer border-top border-block-start-dashed">
                  <div className="d-grid">
                    <SpkButton Buttonvariant="primary-ghost" Customclass="fw-medium waves-effect waves-light table-icon">
                      Complete Statistics
                      <i className="ti ti-arrow-narrow-right ms-2 fs-16 d-inline-block"></i>
                    </SpkButton>
                  </div>
                </div>
              </Card>
            </Col>

            {/* Add a small breakdown table (last 7 days) */}
            <Col xl={12}>
              <Card className="custom-card overflow-hidden">
                <Card.Header className="justify-content-between">
                  <Card.Title>Net Sales Breakdown (Last 7 Days)</Card.Title>
                  <span className="text-muted fs-12">
                    {loadingDunn ? "Loading…" : "Mock data (replace with backend)"}
                  </span>
                </Card.Header>
                <Card.Body className="p-0">
                  <div className="table-responsive">
                    <SpkTablescomponent
                      tableClass="table text-nowrap"
                      header={[
                        { title: "Date" },
                        { title: "Net Sales" },
                        { title: "Last Year (Same Week)" },
                        { title: "Δ" },
                        { title: "%" },
                      ]}
                    >
                      {dunnCur.map((cur, i) => {
                        const ly = dunnLy[i];
                        const delta = cur.netSales - (ly?.netSales ?? 0);
                        const pct = (ly?.netSales ?? 0) === 0 ? null : (delta / (ly!.netSales)) * 100;
                        return (
                          <tr key={cur.date}>
                            <td className="fw-medium">{cur.date}</td>
                            <td>{money(cur.netSales)}</td>
                            <td>{ly ? money(ly.netSales) : "—"}</td>
                            <td>{money(delta)}</td>
                            <td>{pct === null ? "—" : `${pct.toFixed(1)}%`}</td>
                          </tr>
                        );
                      })}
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
};

Sales.layout = "ContentLayout";
export default Sales;
