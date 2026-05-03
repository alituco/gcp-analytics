import React, { useEffect, useState, useMemo } from "react";
import {
  Badge,
  ButtonGroup,
  Button,
  Card,
  Col,
  Form,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import Link from "next/link";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { withBase } from "@/src/lib/api/client";

type Period = "LAST_WEEK" | "MTD" | "QTD" | "YTD" | "4W" | "13W";

const PERIOD_OPTIONS: { value: Period; label: string }[] = [
  { value: "LAST_WEEK", label: "Last Week" },
  { value: "MTD", label: "MTD" },
  { value: "QTD", label: "QTD" },
  { value: "YTD", label: "YTD" },
  { value: "4W", label: "4 Weeks" },
  { value: "13W", label: "13 Weeks" },
];

const USD_INT_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

interface RoyaltyStore {
  storeId: string;
  storeKey: string;
  storeName: string;
  city: string;
  state: string;
  royaltyRateAsOf: number | null;
  adFundRateAsOf: number | null;
  netSales: number;
  netSalesLY: number;
  yoyPct: number;
  royalty: number;
  royaltyLY: number;
  adFund: number;
  adFundLY: number;
  total: number;
  totalLY: number;
  transCount: number;
}

interface RoyaltyTotals {
  netSales: number;
  netSalesLY: number;
  yoyPct: number;
  royalty: number;
  royaltyLY: number;
  adFund: number;
  adFundLY: number;
  total: number;
  totalLY: number;
  storeCount: number;
}

interface RoyaltyResponse {
  brand: string;
  period: Period;
  asOf: string;
  start: string;
  end: string;
  royaltyRate: number;
  adFundRate: number;
  stores: RoyaltyStore[];
  totals: RoyaltyTotals;
}

async function fetchRoyalty(
  period: Period,
  asOf?: string,
): Promise<RoyaltyResponse> {
  const params = new URLSearchParams({ period });
  if (asOf) params.set("asOf", asOf);

  const res = await fetch(withBase(`/api/rusty/royalty?${params.toString()}`), {
    credentials: "include",
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<RoyaltyResponse>;
}

function fmt$(v: number) {
  return USD_INT_FORMATTER.format(v);
}

function fmtRate(v: number | null | undefined) {
  if (v == null || !Number.isFinite(v)) return "--";
  return `${(v * 100).toFixed(2)}%`;
}

function YoyChip({ value }: { value: number }) {
  const pos = value >= 0;
  return (
    <span
      className={`d-inline-flex align-items-center gap-1 ${pos ? "text-success" : "text-danger"}`}
      style={{ fontSize: "11px" }}
    >
      <i className={`ri-arrow-${pos ? "up" : "down"}-s-line`}></i>
      {pos ? "+" : ""}
      {value.toFixed(1)}%
    </span>
  );
}

type SortKey = "netSales" | "royalty" | "adFund" | "total" | "yoyPct";

const RoyaltyPage = () => {
  const { checking } = useRequireAuth();
  const [period, setPeriod] = useState<Period>("MTD");
  const [selectedAsOf, setSelectedAsOf] = useState<string | null>(null);
  const [data, setData] = useState<RoyaltyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("netSales");
  const [sortAsc, setSortAsc] = useState(false);
  const [showExactRates, setShowExactRates] = useState(false);
  const maxAsOf = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const asOfValue = selectedAsOf ?? data?.asOf ?? "";

  useEffect(() => {
    setLoading(true);
    fetchRoyalty(period, selectedAsOf ?? undefined)
      .then(setData)
      .catch((err) => console.error("[Royalty]", err))
      .finally(() => setLoading(false));
  }, [period, selectedAsOf]);

  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.stores].sort((a, b) => {
      const av = a[sortKey] as number;
      const bv = b[sortKey] as number;
      return sortAsc ? av - bv : bv - av;
    });
  }, [data, sortKey, sortAsc]);

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col)
      return <i className="ri-expand-up-down-line text-muted ms-1 fs-11" />;
    return (
      <i
        className={`ri-arrow-${sortAsc ? "up" : "down"}-s-line text-primary ms-1 fs-11`}
      />
    );
  }

  if (checking) return null;

  const periodLabel =
    PERIOD_OPTIONS.find((p) => p.value === period)?.label ?? period;

  return (
    <>
      <Seo title="Royalty & Ad Fund" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Royalty & Ad Fund
          </h1>
          <p className="text-muted fs-13 mb-0">
            {data
              ? `${data.stores.length} stores · ${periodLabel} · ${data.start} – ${data.end} · Royalty ${(data.royaltyRate * 100).toFixed(0)}% · Ad Fund ${(data.adFundRate * 100).toFixed(0)}%`
              : "Loading…"}
          </p>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <div className="d-flex align-items-center gap-2">
            <span className="text-muted fs-12">As of</span>
            <Form.Control
              type="date"
              size="sm"
              value={asOfValue}
              max={maxAsOf}
              onChange={(e) => {
                const next = e.target.value;
                if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
                  setSelectedAsOf(next);
                }
              }}
              style={{ minWidth: 165 }}
            />
            <Button
              size="sm"
              variant={selectedAsOf ? "outline-secondary" : "secondary"}
              onClick={() => setSelectedAsOf(null)}
            >
              Latest
            </Button>
          </div>
          <ButtonGroup size="sm">
            {PERIOD_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                variant={period === opt.value ? "primary" : "outline-secondary"}
                onClick={() => setPeriod(opt.value)}
                style={{ fontSize: "11px" }}
              >
                {opt.label}
              </Button>
            ))}
          </ButtonGroup>
          <Button
            size="sm"
            variant={showExactRates ? "primary" : "outline-secondary"}
            onClick={() => setShowExactRates((v) => !v)}
          >
            {showExactRates ? "Hide Exact Rates" : "Show Exact Rates"}
          </Button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      {data && (
        <Row className="g-3 mb-3">
          {[
            {
              label: "Net Sales",
              value: fmt$(data.totals.netSales),
              sub: `vs ${fmt$(data.totals.netSalesLY)} LY`,
              yoy: data.totals.yoyPct,
              icon: "ri-money-dollar-circle-line",
              color: "#10b981",
            },
            {
              label: `Royalty (${(data.royaltyRate * 100).toFixed(0)}%)`,
              value: fmt$(data.totals.royalty),
              sub: `vs ${fmt$(data.totals.royaltyLY)} LY`,
              yoy: data.totals.yoyPct,
              icon: "ri-percent-line",
              color: "#6366f1",
            },
            {
              label: `Ad Fund (${(data.adFundRate * 100).toFixed(0)}%)`,
              value: fmt$(data.totals.adFund),
              sub: `vs ${fmt$(data.totals.adFundLY)} LY`,
              yoy: data.totals.yoyPct,
              icon: "ri-funds-line",
              color: "#f59e0b",
            },
            {
              label: "Total Obligation",
              value: fmt$(data.totals.total),
              sub: `vs ${fmt$(data.totals.totalLY)} LY`,
              yoy: data.totals.yoyPct,
              icon: "ri-bank-line",
              color: "#ef4444",
            },
          ].map((kpi) => (
            <Col xs={12} sm={6} xl={3} key={kpi.label}>
              <Card className="custom-card h-100">
                <Card.Body className="p-3">
                  <div className="d-flex align-items-center justify-content-between mb-2">
                    <span className="text-muted fs-12">{kpi.label}</span>
                    <div
                      className="d-flex align-items-center justify-content-center rounded-circle"
                      style={{
                        width: 32,
                        height: 32,
                        backgroundColor: `${kpi.color}20`,
                      }}
                    >
                      <i
                        className={`${kpi.icon} fs-16`}
                        style={{ color: kpi.color }}
                      />
                    </div>
                  </div>
                  <div className="fw-semibold fs-18 mb-1">{kpi.value}</div>
                  <div className="d-flex align-items-center gap-2">
                    <YoyChip value={kpi.yoy} />
                    <span className="text-muted fs-11">{kpi.sub}</span>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      )}

      {loading ? (
        <div className="d-flex justify-content-center py-5">
          <Spinner animation="border" variant="primary" />
        </div>
      ) : (
        <Card className="custom-card">
          <Card.Body className="p-0">
            <div style={{ overflowX: "auto" }}>
              <Table hover className="mb-0" style={{ fontSize: "13px" }}>
                <thead>
                  <tr>
                    <th className="ps-4 py-3 text-muted fw-medium">Store</th>
                    <th className="py-3 text-muted fw-medium">Location</th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("netSales")}
                    >
                      Net Sales <SortIcon col="netSales" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("yoyPct")}
                    >
                      YoY % <SortIcon col="yoyPct" />
                    </th>
                    {showExactRates && (
                      <>
                        <th className="py-3 text-end text-muted fw-medium">
                          Royalty Rate
                        </th>
                        <th className="py-3 text-end text-muted fw-medium">
                          Ad Fund Rate
                        </th>
                      </>
                    )}
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("royalty")}
                    >
                      Royalty <SortIcon col="royalty" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("adFund")}
                    >
                      Ad Fund <SortIcon col="adFund" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium pe-4"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("total")}
                    >
                      Total Due <SortIcon col="total" />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.storeId}>
                      <td className="ps-4 py-3">
                        <Link
                          href={`/app/analytics/store/${r.storeId}`}
                          className="text-decoration-none fw-medium"
                        >
                          {r.storeName}
                        </Link>
                      </td>
                      <td className="py-3 text-muted fs-12">
                        {[r.city, r.state].filter(Boolean).join(", ")}
                      </td>
                      <td className="py-3 text-end fw-semibold">
                        {fmt$(r.netSales)}
                        <div style={{ fontSize: "10px", color: "#6e829f" }}>
                          {fmt$(r.netSalesLY)} LY
                        </div>
                      </td>
                      <td className="py-3 text-end">
                        <YoyChip value={r.yoyPct} />
                      </td>
                      {showExactRates && (
                        <>
                          <td className="py-3 text-end text-muted">
                            {fmtRate(r.royaltyRateAsOf)}
                          </td>
                          <td className="py-3 text-end text-muted">
                            {fmtRate(r.adFundRateAsOf)}
                          </td>
                        </>
                      )}
                      <td
                        className="py-3 text-end"
                        style={{ color: "#6366f1" }}
                      >
                        {fmt$(r.royalty)}
                        <div style={{ fontSize: "10px", color: "#6e829f" }}>
                          {fmt$(r.royaltyLY)} LY
                        </div>
                      </td>
                      <td
                        className="py-3 text-end"
                        style={{ color: "#f59e0b" }}
                      >
                        {fmt$(r.adFund)}
                        <div style={{ fontSize: "10px", color: "#6e829f" }}>
                          {fmt$(r.adFundLY)} LY
                        </div>
                      </td>
                      <td className="py-3 text-end pe-4 fw-semibold">
                        {fmt$(r.total)}
                        <div style={{ fontSize: "10px", color: "#6e829f" }}>
                          {fmt$(r.totalLY)} LY
                        </div>
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td
                        colSpan={showExactRates ? 9 : 7}
                        className="text-center py-5 text-muted"
                      >
                        No royalty data available
                      </td>
                    </tr>
                  )}
                </tbody>
                {/* Totals footer */}
                {data && rows.length > 0 && (
                  <tfoot
                    style={{ borderTop: "2px solid rgba(255,255,255,0.1)" }}
                  >
                    <tr style={{ background: "rgba(255,255,255,0.03)" }}>
                      <td className="ps-4 py-3 fw-semibold fs-13" colSpan={2}>
                        System Total ({data.totals.storeCount} stores)
                      </td>
                      <td className="py-3 text-end fw-semibold">
                        {fmt$(data.totals.netSales)}
                      </td>
                      <td className="py-3 text-end">
                        <YoyChip value={data.totals.yoyPct} />
                      </td>
                      {showExactRates && (
                        <>
                          <td className="py-3 text-end text-muted">--</td>
                          <td className="py-3 text-end text-muted">--</td>
                        </>
                      )}
                      <td
                        className="py-3 text-end fw-semibold"
                        style={{ color: "#6366f1" }}
                      >
                        {fmt$(data.totals.royalty)}
                      </td>
                      <td
                        className="py-3 text-end fw-semibold"
                        style={{ color: "#f59e0b" }}
                      >
                        {fmt$(data.totals.adFund)}
                      </td>
                      <td className="py-3 text-end pe-4 fw-semibold text-warning">
                        {fmt$(data.totals.total)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>
          </Card.Body>
        </Card>
      )}
    </>
  );
};

RoyaltyPage.layout = "ContentLayout";
export default RoyaltyPage;
