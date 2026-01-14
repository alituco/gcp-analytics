import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { Fragment, useEffect, useMemo, useState } from "react";
import { Card, Col, Dropdown, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import SpkBreadcrumb from "@/shared/@spk-reusable-components/reusable-uielements/spk-breadcrumb";
import SpkDropdown from "@/shared/@spk-reusable-components/reusable-uielements/spk-dropdown";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import SpkTablescomponent from "@/shared/@spk-reusable-components/reusable-tables/tables-component";
import SpkFlatpickr from "@/shared/@spk-reusable-components/reusable-plugins/spk-flatpicker";

const Spkapexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

/** -----------------------------
 *  Dunn: API wiring (Neon-backed)
 *  ----------------------------- */

const API_BASE_RAW = process.env.NEXT_PUBLIC_API_BASE_URL || "";
const API_BASE = API_BASE_RAW.replace(/\/+$/, "");

if (!API_BASE && process.env.NODE_ENV === "production") {
  throw new Error("NEXT_PUBLIC_API_BASE_URL is missing in production build");
}

// In dev only, fall back to localhost for convenience
const API_BASE_EFFECTIVE =
  API_BASE ||
  (process.env.NODE_ENV !== "production" ? "http://localhost:4000" : "");

// Default assumption date (but user can change it)
const DEFAULT_AS_OF = "2025-09-01";

type StoresResponse = { brand: string; stores: string[] };
type NumLike = number | string | null | undefined;

type DailyRow = {
  day: string; // YYYY-MM-DD
  orders_count: NumLike;
  net_sales: NumLike;
  taxes: NumLike;
  discounts: NumLike;
  gross_sales: NumLike;
  tips: NumLike;
};

type Totals = Omit<DailyRow, "day">;

type DashboardResponse = {
  brand: string;
  store: string;
  range: { start: string; end: string; days: number };
  current: { daily: DailyRow[]; totals: Totals };
  last_year: { daily: DailyRow[]; totals: Totals };
  delta: { net_sales: NumLike; net_sales_pct: NumLike | null };
};

type DunnStore = { id: string; name: string };

async function apiGet<T>(path: string): Promise<T> {
  const url = `${API_BASE_EFFECTIVE}${path}`;
  const res = await fetch(url, { credentials: "include" });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `GET ${path} failed (${res.status}): ${text || res.statusText}`,
    );
  }
  return (await res.json()) as T;
}

/** ✅ UPDATED: "ALL" displays as "All Stores" */
async function fetchDunnStores(): Promise<DunnStore[]> {
  const payload = await apiGet<StoresResponse>("/api/dunn/stores");

  const list: DunnStore[] = payload.stores.map((s) => ({
    id: s,
    name: s === "ALL" ? "All Stores" : s,
  }));

  const hasAll = list.some((x) => x.id === "ALL");
  return hasAll ? list : [{ id: "ALL", name: "All Stores" }, ...list];
}

async function fetchDunnDashboard(
  store: string,
  days: number,
  asOf: string,
): Promise<DashboardResponse> {
  const qs = new URLSearchParams({
    store,
    days: String(days),
    asOf,
  });
  return apiGet<DashboardResponse>(`/api/dunn/dashboard?${qs.toString()}`);
}

/** -----------------------------
 *  Auth guard (redirect to / if session invalid)
 *  ----------------------------- */
function useRequireAuth() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE_EFFECTIVE}/api/auth/me`, {
          credentials: "include",
        });
        if (!res.ok) {
          router.replace("/");
          return;
        }
      } catch {
        router.replace("/");
        return;
      } finally {
        setChecking(false);
      }
    })();
  }, [router]);

  return { checking };
}

/** helpers */
function num(x: NumLike): number {
  if (typeof x === "number") return Number.isFinite(x) ? x : 0;
  if (typeof x === "string") {
    const n = parseFloat(x);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function money(x: NumLike) {
  const n = num(x);
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);

  const formatted = v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return `${sign}$${formatted}`;
}

function shortMD(ymd: string) {
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[1]}/${parts[2]}`;
}

function weekdayFromYMD(ymd: string, style: "short" | "long" = "long") {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  return dt.toLocaleDateString("en-US", { weekday: style, timeZone: "UTC" });
}

function weekdayIndexFromYMD(ymd: string): number {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  return dt.getUTCDay();
}

function shiftYMDByYears(ymd: string, yearsDelta: number): string {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCFullYear(dt.getUTCFullYear() + yearsDelta);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function pct(delta: number, base: number) {
  if (!base) return null;
  return (delta / base) * 100;
}

// IMPORTANT: format local date -> YYYY-MM-DD (avoid timezone shifting)
function formatLocalYMD(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

type TableMode = "exact" | "comparative";
type CardMode = "week" | "day";

type TableRow = {
  curDayName: string;
  curDate: string;
  curNet: number;
  lyDayName: string;
  lyDate: string;
  lyNet: number;
  delta: number;
  pct: number | null;
};

const WEEKDAY_ORDER_SUN_START = [0, 1, 2, 3, 4, 5, 6] as const;

const Sales = () => {
  const { checking } = useRequireAuth();
  const router = useRouter();

  const [stores, setStores] = useState<DunnStore[]>([]);
  /** ✅ FIXED: remove trailing space */
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dash, setDash] = useState<DashboardResponse | null>(null);

  const [tableMode, setTableMode] = useState<TableMode>("exact");
  const [cardMode, setCardMode] = useState<CardMode>("week");
  const [refreshKey, setRefreshKey] = useState(0);

  // user-editable assumed date
  const [asOf, setAsOf] = useState<string>(DEFAULT_AS_OF);
  const assumedNote = useMemo(() => `Assuming today is ${asOf}`, [asOf]);

  const selectedStore = useMemo(
    () =>
      stores.find((s) => s.id === selectedStoreId) ?? {
        id: selectedStoreId,
        name: selectedStoreId,
      },
    [stores, selectedStoreId],
  );

  useEffect(() => {
    if (checking) return;

    (async () => {
      try {
        setErr(null);
        const s = await fetchDunnStores();
        setStores(s);
        setSelectedStoreId(s[0]?.id ?? "ALL");
      } catch (e: any) {
        if (String(e?.message || "").includes("(401)")) router.replace("/");
        setErr(e?.message ?? "Failed to load stores");
      }
    })();
  }, [checking, router]);

  useEffect(() => {
    if (checking) return;

    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const d = await fetchDunnDashboard(selectedStoreId, 7, asOf);
        setDash(d);
      } catch (e: any) {
        if (String(e?.message || "").includes("(401)")) {
          router.replace("/");
          return;
        }
        setErr(e?.message ?? "Failed to load dashboard");
        setDash(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [checking, selectedStoreId, refreshKey, asOf, router]);

  const curDaily = useMemo(
    () => (dash?.current?.daily ?? []) as DailyRow[],
    [dash],
  );
  const lyDaily = useMemo(
    () => (dash?.last_year?.daily ?? []) as DailyRow[],
    [dash],
  );

  // "Day" cards = last day in the window
  const cardDay = useMemo(() => {
    const cur = curDaily.length ? curDaily[curDaily.length - 1] : null;
    const ly = lyDaily.length ? lyDaily[lyDaily.length - 1] : null;
    const label = cur?.day
      ? `${weekdayFromYMD(cur.day, "short")} ${cur.day}`
      : "—";
    return { cur, ly, label };
  }, [curDaily, lyDaily]);

  const cardTotals = useMemo(() => {
    const curSrc: Partial<Totals> | null =
      cardMode === "week"
        ? (dash?.current?.totals ?? null)
        : (cardDay.cur as any);
    const lySrc: Partial<Totals> | null =
      cardMode === "week"
        ? (dash?.last_year?.totals ?? null)
        : (cardDay.ly as any);

    const curOrders = num(curSrc?.orders_count);
    const lyOrders = num(lySrc?.orders_count);

    const curNet = num(curSrc?.net_sales);
    const lyNet = num(lySrc?.net_sales);

    const deltaNet = curNet - lyNet;
    const netPct = pct(deltaNet, lyNet);

    return { curOrders, lyOrders, curNet, lyNet, deltaNet, netPct };
  }, [dash, cardMode, cardDay]);

  const cardSubtitle = useMemo(() => {
    if (cardMode === "week") return "This Week vs Same Week Last Year";
    return `Day: ${cardDay.label} (vs last year window)`;
  }, [cardMode, cardDay.label]);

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
        data: curDaily.map((r) => num(r.net_sales)),
      },
      {
        name: "Last Year (same week)",
        data: lyDaily.map((r) => num(r.net_sales)),
      },
    ];
  }, [curDaily, lyDaily]);

  /** Table rows */
  const tableRows: TableRow[] = useMemo(() => {
    if (!curDaily.length) return [];

    if (tableMode === "exact") {
      return curDaily.map((cur, i) => {
        const ly = lyDaily[i];
        const lyDate = ly?.day ?? shiftYMDByYears(cur.day, -1);

        const curNet = num(cur.net_sales);
        const lyNet = ly ? num(ly.net_sales) : 0;

        const delta = curNet - lyNet;
        const p = pct(delta, lyNet);

        return {
          curDayName: weekdayFromYMD(cur.day, "long"),
          curDate: cur.day,
          curNet,
          lyDayName: weekdayFromYMD(lyDate, "long"),
          lyDate,
          lyNet,
          delta,
          pct: p,
        };
      });
    }

    const curByWd = new Map<number, DailyRow>();
    const lyByWd = new Map<number, DailyRow>();
    for (const r of curDaily) curByWd.set(weekdayIndexFromYMD(r.day), r);
    for (const r of lyDaily) lyByWd.set(weekdayIndexFromYMD(r.day), r);

    const rows: TableRow[] = [];
    for (const wd of WEEKDAY_ORDER_SUN_START) {
      const cur = curByWd.get(wd);
      const ly = lyByWd.get(wd);

      const curDate = cur?.day ?? "—";
      const lyDate = ly?.day ?? "—";

      const curNet = cur ? num(cur.net_sales) : 0;
      const lyNet = ly ? num(ly.net_sales) : 0;

      const delta = curNet - lyNet;
      const p = pct(delta, lyNet);

      const wdName = (() => {
        const base = new Date(Date.UTC(2023, 0, 1 + wd)); // 2023-01-01 is Sunday
        return base.toLocaleDateString("en-US", {
          weekday: "long",
          timeZone: "UTC",
        });
      })();

      rows.push({
        curDayName: wdName,
        curDate,
        curNet,
        lyDayName: wdName,
        lyDate,
        lyNet,
        delta,
        pct: p,
      });
    }
    return rows;
  }, [curDaily, lyDaily, tableMode]);

  const tableModeLabel =
    tableMode === "exact"
      ? "Exact (same dates)"
      : "Comparative (match weekday)";
  const cardModeLabel =
    cardMode === "week" ? "Week comparison" : "Day comparison";

  if (checking) return null;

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

  return (
    <Fragment>
      <Seo title="Dashboards-Sales" />

      {/* Header */}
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

          <h1 className="page-title fw-medium fs-18 mb-0">
            Dunn Brothers — Sales
          </h1>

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
                onClickfunc={() => setAsOf(DEFAULT_AS_OF)}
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
                    {loading ? "Loading…" : "Live from Neon"}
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
                  <span className="text-muted fs-12">Live from Neon</span>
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
                  <div id="dunn-net-sales-graph">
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

            {/* Table with mode toggle */}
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
                      {loading ? "Loading…" : "Live from Neon"}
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
};

Sales.layout = "ContentLayout";
export default Sales;
