import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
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
import {
  createAccountingExport,
  getAccountingExportSettings,
  saveAccountingExportSettings,
} from "@/src/features/franchiseeInvoices/api/franchiseeInvoicesApi";
import type {
  AccountingExportFund,
  AccountingExportSettings,
} from "@/src/features/franchiseeInvoices/api/types";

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
type PageView = "report" | "export" | "options";

function previousCompletedSunday(): string {
  const date = new Date();
  const daysBack = date.getDay() === 0 ? 7 : date.getDay();
  date.setDate(date.getDate() - daysBack);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const RoyaltyPage = () => {
  const { checking } = useRequireAuth();
  const [period, setPeriod] = useState<Period>("MTD");
  const [selectedAsOf, setSelectedAsOf] = useState<string | null>(null);
  const [data, setData] = useState<RoyaltyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("netSales");
  const [sortAsc, setSortAsc] = useState(false);
  const [showExactRates, setShowExactRates] = useState(false);
  const [activeView, setActiveView] = useState<PageView>("report");
  const [exportWeekEnd, setExportWeekEnd] = useState(previousCompletedSunday);
  const [exportFund, setExportFund] = useState<AccountingExportFund>("both");
  const [exporting, setExporting] = useState(false);
  const [accountingSettings, setAccountingSettings] =
    useState<AccountingExportSettings | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [savingOptions, setSavingOptions] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const maxAsOf = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const asOfValue = selectedAsOf ?? data?.asOf ?? "";

  useEffect(() => {
    setLoading(true);
    fetchRoyalty(period, selectedAsOf ?? undefined)
      .then(setData)
      .catch((err) => console.error("[Royalty]", err))
      .finally(() => setLoading(false));
  }, [period, selectedAsOf]);

  const loadAccountingOptions = useCallback(async () => {
    setLoadingOptions(true);
    setExportError(null);
    try {
      const payload = await getAccountingExportSettings();
      setAccountingSettings(payload.settings);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setExportError(`Failed to load export options: ${detail}`);
    } finally {
      setLoadingOptions(false);
    }
  }, []);

  useEffect(() => {
    if (activeView !== "options" || accountingSettings || loadingOptions) {
      return;
    }
    void loadAccountingOptions();
  }, [accountingSettings, activeView, loadAccountingOptions, loadingOptions]);

  const downloadAccountingCsv = useCallback(async () => {
    setExporting(true);
    setExportError(null);
    setExportMessage(null);
    try {
      const result = await createAccountingExport({
        weekEnd: exportWeekEnd,
        fund: exportFund,
      });
      if (result.rowCount === 0) {
        setExportError(
          `No sent invoices were found for ${result.periodStart} to ${result.periodEnd}.`,
        );
        return;
      }
      const url = URL.createObjectURL(
        new Blob([result.csv], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportMessage(
        `Downloaded ${result.rowCount} rows for ${result.fiscalLabel}.`,
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setExportError(`Failed to export invoices: ${detail}`);
    } finally {
      setExporting(false);
    }
  }, [exportFund, exportWeekEnd]);

  const saveAccountingOptions = useCallback(async () => {
    if (!accountingSettings) return;
    setSavingOptions(true);
    setExportError(null);
    setExportMessage(null);
    try {
      const payload = await saveAccountingExportSettings({
        tranIdTemplate: accountingSettings.tranIdTemplate,
        account: accountingSettings.account,
        subsidiary: accountingSettings.subsidiary,
        customers: accountingSettings.customers.map((customer) => ({
          storeId: customer.storeId,
          customerName: customer.customerName,
          includeInExport: customer.includeInExport,
        })),
      });
      setAccountingSettings(payload.settings);
      setExportMessage("Accounting export options saved.");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setExportError(`Failed to save export options: ${detail}`);
    } finally {
      setSavingOptions(false);
    }
  }, [accountingSettings]);

  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.stores].sort((a, b) => {
      const av = a[sortKey] as number;
      const bv = b[sortKey] as number;
      return sortAsc ? av - bv : bv - av;
    });
  }, [data, sortKey, sortAsc]);

  const filteredCustomers = useMemo(() => {
    const customers = accountingSettings?.customers ?? [];
    const query = customerQuery.trim().toLowerCase();
    if (!query) return customers;
    return customers.filter((customer) =>
      [customer.storeKey, customer.storeName, customer.customerName]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }, [accountingSettings?.customers, customerQuery]);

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
            {activeView === "report"
              ? data
                ? `${data.stores.length} stores · ${periodLabel} · ${data.start} – ${data.end} · Royalty ${(data.royaltyRate * 100).toFixed(0)}% · Ad Fund ${(data.adFundRate * 100).toFixed(0)}%`
                : "Loading…"
              : activeView === "export"
                ? "Accounting invoice upload"
                : "Accounting export defaults and customer names"}
          </p>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <ButtonGroup size="sm">
            {(
              [
                ["report", "Report"],
                ["export", "Export CSV"],
                ["options", "Options"],
              ] as Array<[PageView, string]>
            ).map(([view, label]) => (
              <Button
                key={view}
                variant={activeView === view ? "primary" : "outline-secondary"}
                onClick={() => {
                  setActiveView(view);
                  setExportError(null);
                  setExportMessage(null);
                }}
              >
                {label}
              </Button>
            ))}
          </ButtonGroup>
          {activeView === "report" ? (
            <>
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
                    variant={
                      period === opt.value ? "primary" : "outline-secondary"
                    }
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
            </>
          ) : null}
        </div>
      </div>

      {exportError ? <Alert variant="danger">{exportError}</Alert> : null}
      {exportMessage ? <Alert variant="success">{exportMessage}</Alert> : null}

      {activeView === "export" ? (
        <Card className="custom-card">
          <Card.Header>
            <Card.Title className="mb-0">Invoice Upload CSV</Card.Title>
          </Card.Header>
          <Card.Body>
            <Row className="g-3 align-items-end">
              <Col sm={6} lg={3}>
                <Form.Label>Week ending</Form.Label>
                <Form.Control
                  type="date"
                  value={exportWeekEnd}
                  onChange={(e) => setExportWeekEnd(e.target.value)}
                />
              </Col>
              <Col sm={6} lg={3}>
                <Form.Label>Fund</Form.Label>
                <Form.Select
                  value={exportFund}
                  onChange={(e) =>
                    setExportFund(e.target.value as AccountingExportFund)
                  }
                >
                  <option value="both">Royalty + Advertising Fund</option>
                  <option value="royalty">Royalty Fund</option>
                  <option value="adFund">Advertising Fund</option>
                </Form.Select>
              </Col>
              <Col sm={6} lg={3}>
                <Button
                  variant="primary"
                  className="d-inline-flex align-items-center gap-2"
                  onClick={() => void downloadAccountingCsv()}
                  disabled={exporting || !exportWeekEnd}
                >
                  {exporting ? (
                    <Spinner animation="border" size="sm" />
                  ) : (
                    <i className="ri-download-2-line" />
                  )}
                  Export CSV
                </Button>
              </Col>
            </Row>
          </Card.Body>
        </Card>
      ) : null}

      {activeView === "options" ? (
        loadingOptions ? (
          <div className="d-flex justify-content-center py-5">
            <Spinner animation="border" variant="primary" />
          </div>
        ) : accountingSettings ? (
          <Card className="custom-card">
            <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
              <Card.Title className="mb-0">Export Options</Card.Title>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void saveAccountingOptions()}
                disabled={savingOptions}
              >
                {savingOptions ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  "Save Options"
                )}
              </Button>
            </Card.Header>
            <Card.Body>
              <Row className="g-3 mb-4">
                <Col md={4}>
                  <Form.Label>tranId template</Form.Label>
                  <Form.Control
                    value={accountingSettings.tranIdTemplate}
                    onChange={(e) =>
                      setAccountingSettings((prev) =>
                        prev
                          ? { ...prev, tranIdTemplate: e.target.value }
                          : prev,
                      )
                    }
                  />
                </Col>
                <Col md={3}>
                  <Form.Label>Account</Form.Label>
                  <Form.Control
                    value={accountingSettings.account}
                    onChange={(e) =>
                      setAccountingSettings((prev) =>
                        prev ? { ...prev, account: e.target.value } : prev,
                      )
                    }
                  />
                </Col>
                <Col md={2}>
                  <Form.Label>Subsidiary</Form.Label>
                  <Form.Control
                    value={accountingSettings.subsidiary}
                    onChange={(e) =>
                      setAccountingSettings((prev) =>
                        prev ? { ...prev, subsidiary: e.target.value } : prev,
                      )
                    }
                  />
                </Col>
                <Col md={3}>
                  <Form.Label>Bill country</Form.Label>
                  <Form.Control
                    value={accountingSettings.billCountry}
                    readOnly
                  />
                </Col>
              </Row>

              <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2">
                <h2 className="fs-14 fw-semibold mb-0">Customer Names</h2>
                <Form.Control
                  size="sm"
                  value={customerQuery}
                  onChange={(e) => setCustomerQuery(e.target.value)}
                  placeholder="Search stores"
                  style={{ width: 240, maxWidth: "100%" }}
                />
              </div>
              <div style={{ overflowX: "auto" }}>
                <Table hover className="mb-0 align-middle">
                  <thead>
                    <tr>
                      <th style={{ width: 100 }}>Include</th>
                      <th style={{ width: 120 }}>Store</th>
                      <th>Location</th>
                      <th style={{ minWidth: 320 }}>Customer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCustomers.map((customer) => (
                      <tr
                        key={customer.storeId}
                        className={customer.includeInExport ? "" : "opacity-50"}
                      >
                        <td>
                          <Form.Check
                            type="switch"
                            aria-label={`Include ${customer.storeName} in CSV exports`}
                            checked={customer.includeInExport}
                            onChange={(e) => {
                              const includeInExport = e.target.checked;
                              setAccountingSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      customers: prev.customers.map((item) =>
                                        item.storeId === customer.storeId
                                          ? { ...item, includeInExport }
                                          : item,
                                      ),
                                    }
                                  : prev,
                              );
                            }}
                          />
                        </td>
                        <td className="fw-semibold">#{customer.storeKey}</td>
                        <td className="text-muted">{customer.storeName}</td>
                        <td>
                          <Form.Control
                            size="sm"
                            value={customer.customerName}
                            onChange={(e) => {
                              const customerName = e.target.value;
                              setAccountingSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      customers: prev.customers.map((item) =>
                                        item.storeId === customer.storeId
                                          ? { ...item, customerName }
                                          : item,
                                      ),
                                    }
                                  : prev,
                              );
                            }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>
        ) : null
      ) : null}

      {activeView === "report" ? (
        <>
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
                        <th className="ps-4 py-3 text-muted fw-medium">
                          Store
                        </th>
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
                          <td
                            className="ps-4 py-3 fw-semibold fs-13"
                            colSpan={2}
                          >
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
      ) : null}
    </>
  );
};

RoyaltyPage.layout = "ContentLayout";
export default RoyaltyPage;
