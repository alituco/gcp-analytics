import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Card,
  Collapse,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import {
  getDunnDataValidation,
  getDunnItemReconciliation,
} from "../api/dataValidationApi";
import type {
  DunnDataValidationDay,
  DunnDataValidationResponse,
  DunnDataValidationStatus,
  DunnItemReconciliationResponse,
} from "../api/types";
import DataValidationBrandSwitch from "./DataValidationBrandSwitch";
import styles from "./DataValidationDashboard.module.css";
import DunnItemReconciliationPanel from "./DunnItemReconciliationPanel";
import MetricCoveragePanel from "./MetricCoveragePanel";

type ViewMode = "checks" | "items" | "operational";

const moneyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function formatMoney(cents: number | null): string {
  return cents === null ? "-" : moneyFormatter.format(cents / 100);
}

function formatInteger(value: number | null): string {
  return value === null ? "-" : integerFormatter.format(value);
}

function formatPercent(value: number | null, digits = 2): string {
  return value === null ? "-" : `${value.toFixed(digits)}%`;
}

function formatDate(value: string | null): string {
  if (!value) return "-";
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function formatMonth(value: string): string {
  return formatDate(`${value}-01`).replace(/ 1,/, "");
}

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  let normalized = value.trim().replace(/ UTC$/, "Z");
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(" ", "T");
  }
  normalized = normalized.replace(/\.(\d{3})\d*(Z)?$/, ".$1$2");
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized) &&
    !/[Z+-]/.test(normalized.slice(10))
  ) {
    normalized += "Z";
  }
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function statusVariant(
  status: DunnDataValidationStatus,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "healthy") return "success";
  if (status === "pending" || status === "review") return "warning";
  if (status === "missing") return "danger";
  return "secondary";
}

function statusLabel(status: DunnDataValidationStatus): string {
  if (status === "healthy") return "Healthy";
  if (status === "pending") return "Pending";
  if (status === "review") return "Review required";
  if (status === "missing") return "Missing source data";
  return "No data expected";
}

function differenceVariant(
  differencePct: number | null,
): "success" | "warning" | "danger" | "secondary" {
  if (differencePct === null) return "secondary";
  const absolute = Math.abs(differencePct);
  if (absolute <= 0.1) return "success";
  if (absolute <= 1) return "warning";
  return "danger";
}

function differenceTextVariant(differencePct: number | null): "dark" | "light" {
  const variant = differenceVariant(differencePct);
  return variant === "success" || variant === "warning" ? "dark" : "light";
}

function sourceLabel(value: string): string {
  if (value === "qu_legacy") return "QU historical";
  if (value === "plum_historical_tlog") return "Historical Plum";
  if (value === "anyconnector_webhook") return "AnyConnector webhook";
  return value || "Unknown";
}

function storeNumber(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? String(Math.trunc(parsed)).padStart(3, "0")
    : value;
}

function SummaryCard({
  label,
  value,
  meta,
}: {
  label: string;
  value: string;
  meta: string;
}) {
  return (
    <div className={styles.summaryCard}>
      <span className={styles.summaryLabel}>{label}</span>
      <span className={styles.summaryValue}>{value}</span>
      <span className={styles.summaryMeta}>{meta}</span>
    </div>
  );
}

function StoreDetails({ day }: { day: DunnDataValidationDay }) {
  const stores = useMemo(
    () =>
      [...day.stores].sort((left, right) => {
        const rank = (status: DunnDataValidationStatus) => {
          if (status === "missing") return 0;
          if (status === "review") return 1;
          return 2;
        };
        return (
          rank(left.status) - rank(right.status) ||
          Number(left.storeId) - Number(right.storeId)
        );
      }),
    [day.stores],
  );

  return (
    <div className={styles.storeDetail}>
      <div className={styles.storeDetailHeader}>
        <div>
          <strong>Store comparison</strong>
          <span>
            {formatInteger(day.missingCanonicalStoreDays)} missing source;{" "}
            {formatInteger(day.reviewStoreDays)} outside tolerance
          </span>
        </div>
        <span>{formatInteger(stores.length)} control store-days</span>
      </div>
      <div className={styles.nestedTableWrap}>
        <Table
          size="sm"
          hover
          className={`mb-0 ${styles.nestedTable} ${styles.centerMiddleColumns}`}
        >
          <thead>
            <tr>
              <th>Status</th>
              <th>Store</th>
              <th className="text-end">Direct Plum Control</th>
              <th className="text-end">Canonical Checks</th>
              <th className="text-end">Sales Difference</th>
              <th className="text-end">Transaction Difference</th>
              <th className="text-end">Check QA</th>
              <th>Authoritative Source</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((store) => (
              <tr
                key={store.storeId}
                className={
                  store.status === "review" || store.status === "missing"
                    ? styles.issueRow
                    : undefined
                }
              >
                <td>
                  <Badge bg={statusVariant(store.status)}>
                    {statusLabel(store.status)}
                  </Badge>
                </td>
                <td className={styles.monthCell}>
                  {store.storeName}
                  <span className={styles.subValue}>
                    #{storeNumber(store.storeId)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.controlSalesCents)}
                  <span className={styles.subValue}>
                    {formatInteger(store.controlTransactions)} tx
                  </span>
                  <span className={styles.subValue}>
                    {store.expectedSalesSource || "Control snapshot"}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.canonicalSalesCents)}
                  <span className={styles.subValue}>
                    Raw {formatMoney(store.rawCanonicalSalesCents)}; adjustment
                    -{formatMoney(store.reportingAdjustmentCents)}
                  </span>
                  <span className={styles.subValue}>
                    {formatInteger(store.canonicalChecks)} eligible checks
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.salesDifferenceCents)}
                  <span className={styles.subValue}>
                    {formatPercent(store.salesDifferencePct, 3)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatInteger(store.transactionDifference)}
                  <span className={styles.subValue}>
                    {formatPercent(store.transactionDifferencePct, 3)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatInteger(store.sourceCheckRows)} source rows
                  <span className={styles.subValue}>
                    {formatInteger(store.nonReportingChecks)} excluded
                  </span>
                </td>
                <td>
                  {sourceLabel(store.sourceDataset)}
                  <span className={styles.subValue}>
                    {store.authorityReason}
                  </span>
                  <span className={styles.subValue}>
                    {formatTimestamp(store.latestSourceIngestedAtUtc)}
                  </span>
                </td>
              </tr>
            ))}
            {stores.length === 0 ? (
              <tr>
                <td colSpan={8} className={styles.noRows}>
                  No store rows were found for this business date.
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

export default function DunnDataValidationDashboard() {
  const [report, setReport] = useState<DunnDataValidationResponse | null>(null);
  const [itemReport, setItemReport] =
    useState<DunnItemReconciliationResponse | null>(null);
  const [mode, setMode] = useState<ViewMode>("checks");
  const [operationalVisited, setOperationalVisited] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemRefreshing, setItemRefreshing] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());

  const load = useCallback(async (refresh = false) => {
    try {
      refresh ? setRefreshing(true) : setLoading(true);
      setError(null);
      setReport(await getDunnDataValidation(refresh));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load Dunn data validation.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadItems = useCallback(async (refresh = false) => {
    try {
      refresh ? setItemRefreshing(true) : setItemLoading(true);
      setItemError(null);
      setItemReport(await getDunnItemReconciliation(refresh));
    } catch (loadError) {
      setItemError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load Dunn item reconciliation.",
      );
    } finally {
      setItemLoading(false);
      setItemRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const months = useMemo(
    () => [...(report?.months ?? [])].reverse(),
    [report?.months],
  );

  const activeStatus =
    mode === "checks"
      ? report?.status
      : mode === "items"
        ? itemReport?.status
        : undefined;
  const activeLoading =
    mode === "checks"
      ? loading || refreshing
      : mode === "items"
        ? itemLoading || itemRefreshing
        : false;

  const selectMode = (nextMode: ViewMode) => {
    setMode(nextMode);
    if (nextMode === "operational") setOperationalVisited(true);
    if (nextMode === "items" && !itemReport && !itemLoading) {
      void loadItems();
    }
  };

  const refreshActiveMode = () => {
    if (mode === "checks") {
      void load(true);
    } else if (mode === "items") {
      void loadItems(true);
    }
  };

  const toggleDate = (businessDate: string) => {
    setExpandedDates((current) => {
      const next = new Set(current);
      next.has(businessDate)
        ? next.delete(businessDate)
        : next.add(businessDate);
      return next;
    });
  };

  return (
    <Fragment>
      <Seo title="Dunn Brothers Data Validation" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <h1 className="page-title fw-semibold fs-20 mb-0">
              Dunn Brothers Data Validation
            </h1>
            {activeStatus ? (
              <Badge bg={statusVariant(activeStatus)}>
                {statusLabel(activeStatus)}
              </Badge>
            ) : null}
          </div>
          <div className="text-muted fs-13">
            {mode === "checks"
              ? "Direct Plum control vs authoritative canonical checks"
              : mode === "items"
                ? "Webhook check net sales vs adjusted item totals"
                : "Labor and invoice-purchase source coverage and scorecard eligibility"}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <DataValidationBrandSwitch activeBrand="dunn_brothers" />
          <ButtonGroup aria-label="Validation view">
            <Button
              variant={mode === "checks" ? "primary" : "outline-secondary"}
              aria-pressed={mode === "checks"}
              onClick={() => selectMode("checks")}
            >
              Check Summaries
            </Button>
            <Button
              variant={mode === "items" ? "primary" : "outline-secondary"}
              aria-pressed={mode === "items"}
              onClick={() => selectMode("items")}
            >
              Items
            </Button>
            <Button
              variant={mode === "operational" ? "primary" : "outline-secondary"}
              aria-pressed={mode === "operational"}
              onClick={() => selectMode("operational")}
            >
              Operational
            </Button>
          </ButtonGroup>
          {mode !== "operational" ? (
            <>
              <Button
                variant={showOverview ? "secondary" : "outline-secondary"}
                aria-expanded={showOverview}
                aria-controls={
                  mode === "checks"
                    ? "dunn-validation-overview"
                    : "dunn-item-validation-overview"
                }
                onClick={() => setShowOverview((value) => !value)}
              >
                <i className="ri-bar-chart-box-line me-1" aria-hidden="true" />
                Overview
              </Button>
              <Button
                variant={showSources ? "secondary" : "outline-secondary"}
                className="btn-icon"
                title="Data sources and calculation rules"
                aria-label="Data sources and calculation rules"
                aria-expanded={showSources}
                aria-controls="dunn-validation-sources"
                onClick={() => setShowSources((value) => !value)}
              >
                <i className="ri-information-line" aria-hidden="true" />
              </Button>
              <Button
                variant="outline-secondary"
                className="btn-icon"
                title="Refresh validation data"
                aria-label="Refresh validation data"
                disabled={activeLoading}
                onClick={refreshActiveMode}
              >
                {(mode === "checks" && refreshing) ||
                (mode === "items" && itemRefreshing) ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  <i className="ri-refresh-line" aria-hidden="true" />
                )}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {mode === "checks" && error ? (
        <Alert variant="danger">{error}</Alert>
      ) : null}

      {mode === "checks" && report?.freshness.stale ? (
        <Alert variant="warning" className={styles.preWebhookNote}>
          Silver is materialized through{" "}
          {formatDate(report.freshness.materializedThroughDate)}; the current
          T-1 target is {formatDate(report.range.targetEndDate)}.
        </Alert>
      ) : null}

      <Collapse in={mode !== "operational" && showSources}>
        <div id="dunn-validation-sources" className={styles.sourceStrip}>
          {mode === "checks" ? (
            <>
              <div className={styles.sourceItem}>
                Direct control
                <strong>{report?.definitions.control ?? "-"}</strong>
              </div>
              <div className={styles.sourceItem}>
                Canonical checks
                <strong>{report?.definitions.canonical ?? "-"}</strong>
              </div>
              <div className={styles.sourceItem}>
                Source selection
                <strong>{report?.definitions.sourceSelection ?? "-"}</strong>
              </div>
              <div className={styles.sourceItem}>
                Reporting adjustment
                <strong>
                  {report?.definitions.reportingAdjustment ?? "-"}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Timing
                <strong>{report?.definitions.timing ?? "-"}</strong>
              </div>
              <div className={`${styles.sourceItem} ms-lg-auto`}>
                Silver materialized
                <strong>
                  {formatTimestamp(report?.freshness.materializedAtUtc ?? null)}
                </strong>
              </div>
            </>
          ) : (
            <>
              <div className={styles.sourceItem}>
                Webhook checks
                <strong>
                  {itemReport?.definitions.webhookChecks ?? "Loading..."}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Item facts
                <strong>{itemReport?.definitions.items ?? "Loading..."}</strong>
              </div>
              <div className={styles.sourceItem}>
                Adjusted items
                <strong>
                  {itemReport?.definitions.adjustedItems ?? "Loading..."}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Coverage
                <strong>
                  {itemReport?.definitions.coverage ?? "Loading..."}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Timing
                <strong>
                  {itemReport?.definitions.timing ?? "Loading..."}
                </strong>
              </div>
              <div className={`${styles.sourceItem} ms-lg-auto`}>
                Latest items received
                <strong>
                  {formatTimestamp(
                    itemReport?.freshness.latestItemIngestedAtUtc ?? null,
                  )}
                </strong>
              </div>
            </>
          )}
        </div>
      </Collapse>

      {operationalVisited ? (
        <div hidden={mode !== "operational"}>
          <MetricCoveragePanel brandKey="dunn_brothers" />
        </div>
      ) : null}

      {mode === "operational" ? null : mode === "items" ? (
        <DunnItemReconciliationPanel
          report={itemReport}
          loading={itemLoading}
          error={itemError}
          showOverview={showOverview}
        />
      ) : loading && !report ? (
        <div className={styles.emptyState}>
          <Spinner animation="border" className="me-2" />
          Loading Dunn validation data...
        </div>
      ) : report ? (
        <>
          <Card className="custom-card">
            <Card.Header className="d-flex align-items-center justify-content-between gap-2">
              <div>
                <Card.Title className="mb-1">Latest Business Days</Card.Title>
                <span className="text-muted fs-12">
                  Select a row to inspect the required source for every store
                </span>
              </div>
              <Badge bg="light" text="dark">
                Through {formatDate(report.range.endDate)}
              </Badge>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.recentTableWrap}>
                <Table
                  hover
                  className={`mb-0 ${styles.dunnRecentTable} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th aria-label="Expand store details" />
                      <th>Business Date</th>
                      <th className="text-end">Direct Plum Control</th>
                      <th className="text-end">Canonical Checks</th>
                      <th className="text-end">Sales Difference</th>
                      <th className="text-end">Transaction Difference</th>
                      <th className="text-end">Coverage</th>
                      <th className="text-end">QA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.days.map((day) => {
                      const expanded = expandedDates.has(day.businessDate);
                      return (
                        <Fragment key={day.businessDate}>
                          <tr
                            className={styles.expandableRow}
                            onClick={() => toggleDate(day.businessDate)}
                          >
                            <td className={styles.expandCell}>
                              <Button
                                size="sm"
                                variant="link"
                                className="btn-icon"
                                title={
                                  expanded
                                    ? "Hide store comparison"
                                    : "Show store comparison"
                                }
                                aria-label={
                                  expanded
                                    ? "Hide store comparison"
                                    : "Show store comparison"
                                }
                                aria-expanded={expanded}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleDate(day.businessDate);
                                }}
                              >
                                <i
                                  className={
                                    expanded
                                      ? "ri-arrow-down-s-line"
                                      : "ri-arrow-right-s-line"
                                  }
                                  aria-hidden="true"
                                />
                              </Button>
                            </td>
                            <td className={styles.monthCell}>
                              {formatDate(day.businessDate)}
                              <span className={styles.subValue}>
                                <Badge bg={statusVariant(day.status)}>
                                  {statusLabel(day.status)}
                                </Badge>
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.controlSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(day.controlTransactions)} tx
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.canonicalSalesCents)}
                              <span className={styles.subValue}>
                                Raw {formatMoney(day.rawCanonicalSalesCents)};
                                adjustment -
                                {formatMoney(day.reportingAdjustmentCents)}
                              </span>
                              <span className={styles.subValue}>
                                {formatInteger(day.canonicalChecks)} eligible
                                checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(day.salesDifferencePct)}
                                text={differenceTextVariant(
                                  day.salesDifferencePct,
                                )}
                                className={styles.readableMetricBadge}
                              >
                                {formatMoney(day.salesDifferenceCents)}
                              </Badge>
                              <span className={styles.subValue}>
                                {formatPercent(day.salesDifferencePct, 3)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.transactionDifference)}
                              <span className={styles.subValue}>
                                {formatPercent(day.transactionDifferencePct, 3)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(day.coveragePct, 1)}
                              <span className={styles.subValue}>
                                {formatInteger(day.coveredPositiveStoreDays)} /{" "}
                                {formatInteger(day.positiveControlStoreDays)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.missingCanonicalStoreDays)}
                              missing
                              <span className={styles.subValue}>
                                {formatInteger(day.reviewStoreDays)} review;{" "}
                                {formatInteger(day.nonReportingChecks)} excluded
                              </span>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className={styles.expandedDetailRow}>
                              <td colSpan={8}>
                                <StoreDetails day={day} />
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>

          <Collapse in={showOverview}>
            <div
              id="dunn-validation-overview"
              className={styles.overviewSection}
            >
              <div className={styles.summaryGrid}>
                <SummaryCard
                  label="Direct Plum Control Sales"
                  value={formatMoney(report.summary.controlSalesCents)}
                  meta={`Compared from ${formatDate(report.range.startDate)}`}
                />
                <SummaryCard
                  label="Canonical Check Sales"
                  value={formatMoney(report.summary.canonicalSalesCents)}
                  meta={`Raw ${formatMoney(
                    report.summary.rawCanonicalSalesCents,
                  )}; adjustment -${formatMoney(
                    report.summary.reportingAdjustmentCents,
                  )}`}
                />
                <SummaryCard
                  label="Sales Difference"
                  value={formatMoney(report.summary.salesDifferenceCents)}
                  meta={`${formatPercent(
                    report.summary.salesDifferencePct,
                    3,
                  )}; ${formatPercent(
                    report.summary.salesAccuracyPct,
                    3,
                  )} accuracy`}
                />
              </div>

              <Card className="custom-card mb-0">
                <Card.Header>
                  <Card.Title className="mb-1">
                    Monthly Dunn Validation
                  </Card.Title>
                  <span className="text-muted fs-12">
                    January 2025 through {formatMonth(months[0]?.month ?? "")}
                  </span>
                </Card.Header>
                <Card.Body className="p-0">
                  <div className={styles.tableWrap}>
                    <Table
                      hover
                      className={`mb-0 ${styles.dunnMonthlyTable} ${styles.centerMiddleColumns}`}
                    >
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="text-end">Direct Plum Control</th>
                          <th className="text-end">Canonical Checks</th>
                          <th className="text-end">Sales Difference</th>
                          <th className="text-end">Transaction Difference</th>
                          <th className="text-end">Accuracy</th>
                          <th className="text-end">Coverage</th>
                          <th className="text-end">QA</th>
                        </tr>
                      </thead>
                      <tbody>
                        {months.map((month) => (
                          <tr key={month.month}>
                            <td className={styles.monthCell}>
                              {formatMonth(month.month)}
                              <span className={styles.subValue}>
                                <Badge bg={statusVariant(month.status)}>
                                  {statusLabel(month.status)}
                                </Badge>
                                {month.sourceDatasets.length > 0
                                  ? `; ${month.sourceDatasets
                                      .map(sourceLabel)
                                      .join(", ")}`
                                  : ""}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.controlSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(month.controlTransactions)} tx
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.canonicalSalesCents)}
                              <span className={styles.subValue}>
                                Raw {formatMoney(month.rawCanonicalSalesCents)};
                                adjustment -
                                {formatMoney(month.reportingAdjustmentCents)}
                              </span>
                              <span className={styles.subValue}>
                                {formatInteger(month.canonicalChecks)} eligible
                                checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(month.salesDifferencePct)}
                                text={differenceTextVariant(
                                  month.salesDifferencePct,
                                )}
                                className={styles.readableMetricBadge}
                              >
                                {formatMoney(month.salesDifferenceCents)}
                              </Badge>
                              <span className={styles.subValue}>
                                {formatPercent(month.salesDifferencePct, 3)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(month.transactionDifference)}
                              <span className={styles.subValue}>
                                {formatPercent(
                                  month.transactionDifferencePct,
                                  3,
                                )}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(month.salesAccuracyPct, 3)}
                              <span className={styles.subValue}>
                                {formatPercent(
                                  month.withinOnePctSalesStoreDayPct,
                                  1,
                                )}{" "}
                                within 1%
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(month.coveragePct, 1)}
                              <span className={styles.subValue}>
                                {formatInteger(month.coveredPositiveStoreDays)}{" "}
                                /{" "}
                                {formatInteger(month.positiveControlStoreDays)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(month.missingCanonicalStoreDays)}{" "}
                              missing
                              <span className={styles.subValue}>
                                {formatInteger(month.reviewStoreDays)} review;{" "}
                                {formatInteger(month.noDataExpectedStoreDays)}{" "}
                                no data expected
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </Card.Body>
              </Card>
            </div>
          </Collapse>
        </>
      ) : null}
    </Fragment>
  );
}
