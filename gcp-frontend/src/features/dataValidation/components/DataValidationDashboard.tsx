import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Card,
  Collapse,
  OverlayTrigger,
  Popover,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import {
  getOloPipelineValidation,
  getRustyDataValidation,
} from "../api/dataValidationApi";
import type {
  DataValidationDay,
  DataValidationMonth,
  OloPipelineStatus,
  OloPipelineValidationResponse,
  RustyDataValidationResponse,
  ValidationMetric,
} from "../api/types";
import DataValidationBrandSwitch from "./DataValidationBrandSwitch";
import MetricCoveragePanel from "./MetricCoveragePanel";
import styles from "./DataValidationDashboard.module.css";
import {
  validationComparisonReason,
  validationComparisonText,
  validationHistoricalRows,
  validationMoney,
  validationSalesPresentation,
  validationStoreBreakdown,
} from "../rustyValidationPresentation";
import {
  RustyValidationFreshness,
  RustyValidationSalesValue,
} from "./RustyValidationValues";

type ValidationDataset = "checks" | "items";
type ViewMode = ValidationDataset | "operational";

const EMPTY_COMPARISON_SCOPE: RustyDataValidationResponse["comparisonScope"] = {
  includedSources: [],
  excluded: {
    sources: [],
    storeDays: 0,
    positiveStoreDays: 0,
    netSalesCents: 0,
    transactions: 0,
    firstDate: null,
    lastDate: null,
  },
};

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

function formatMonth(value: string): string {
  const parsed = new Date(`${value}-01T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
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

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

function formatSource(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === "plum_pos") return "Plum";
  if (normalized === "altametrics") return "Altametrics";
  if (normalized === "toast_pos") return "Toast";
  return value;
}

function formatSourceList(values: string[]): string {
  const labels = [...new Set(values.map(formatSource))];
  if (labels.length === 0) return "No sources";
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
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

function metricFor(
  period: Pick<DataValidationMonth | DataValidationDay, "checks" | "items">,
  mode: ValidationDataset,
): ValidationMetric {
  return mode === "checks" ? period.checks : period.items;
}

function oloStatusVariant(
  status: OloPipelineStatus,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "healthy") return "success";
  if (status === "pending") return "warning";
  if (status === "review") return "danger";
  return "secondary";
}

function oloStatusLabel(status: OloPipelineStatus): string {
  if (status === "healthy") return "Healthy";
  if (status === "pending") return "Pending";
  if (status === "review") return "Review required";
  return "No data";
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

function storeLabel(storeId: string, storeName: string): string {
  const normalizedId = storeId.replace(/^0+/, "") || "0";
  return `#${normalizedId} ${storeName}`;
}

function DifferenceBreakdown({
  day,
  mode,
}: {
  day: DataValidationDay;
  mode: ValidationDataset;
}) {
  const [showBreakdown, setShowBreakdown] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const metric = metricFor(day, mode);
  const breakdown = validationStoreBreakdown(day.stores, mode);
  const stores = breakdown.observed;
  const unavailableStores = breakdown.unavailable;
  const grossMissingSalesCents = breakdown.salesShortfallCents;
  const grossMissingRows = breakdown.rowShortfall;
  const excessSalesCents = breakdown.salesOverageCents;

  const keepBreakdownOpen = () => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setShowBreakdown(true);
  };

  const scheduleBreakdownClose = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setShowBreakdown(false);
      hideTimer.current = null;
    }, 250);
  };

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  const overlay = (
    <Popover
      id={`rusty-difference-${mode}-${day.businessDate}`}
      className={styles.differencePopover}
      onMouseEnter={keepBreakdownOpen}
      onMouseLeave={scheduleBreakdownClose}
    >
      <Popover.Header as="h3">Store comparison details</Popover.Header>
      <Popover.Body>
        {unavailableStores.length > 0 ? (
          <div className="mb-3">
            <strong>
              Source data unavailable: {formatInteger(unavailableStores.length)}{" "}
              active stores
            </strong>
            <div className={styles.differenceStoreList}>
              {unavailableStores.map((store) => (
                <div className={styles.differenceStoreRow} key={store.storeId}>
                  <span className={styles.differenceStoreName}>
                    {storeLabel(store.storeId, store.storeName)}
                  </span>
                  <span className={styles.differenceStoreValues}>
                    Unavailable
                  </span>
                </div>
              ))}
            </div>
            <div className={styles.differenceNote}>
              Sales and transaction differences cannot be calculated without
              source data.
            </div>
          </div>
        ) : null}
        {stores.length > 0 ? (
          <>
            <div className="mb-1">Observed shortfalls at matched stores</div>
            <div className={styles.differenceTotals}>
              <strong>{formatMoney(grossMissingSalesCents)}</strong>
              <span>
                {formatInteger(grossMissingRows)} fewer{" "}
                {mode === "checks" ? "checks" : "item checks"}
              </span>
            </div>
            <div className={styles.differenceStoreList}>
              {stores.map((store) => (
                <div className={styles.differenceStoreRow} key={store.storeId}>
                  <span className={styles.differenceStoreName}>
                    {storeLabel(store.storeId, store.storeName)}
                  </span>
                  <span className={styles.differenceStoreValues}>
                    {validationMoney(store.salesShortfallCents)} sales
                    <span aria-hidden="true"> · </span>
                    {formatInteger(store.rowShortfall)}{" "}
                    {mode === "checks" ? "checks" : "item checks"}
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <span className={styles.differenceEmpty}>
            No shortfall was identified in the available store comparisons.
          </span>
        )}
        <div className={styles.differenceNote}>
          {metric.availability === "complete" ? (
            <>
              Net difference:{" "}
              {validationComparisonText(
                metric,
                metric.differenceCents,
                "money",
              )}
              .
              {excessSalesCents > 0
                ? ` ${formatMoney(excessSalesCents)} of sales overages at other matched stores offset the shortfalls above.`
                : " Store comparisons use each reference sales row and its observed adjusted source sales."}
            </>
          ) : metric.expectedStoreDays === 0 ? (
            "No activity expected. No source data was observed for comparison."
          ) : (
            "The full-day difference and accuracy are unavailable until all required store comparisons are present."
          )}
        </div>
      </Popover.Body>
    </Popover>
  );

  return (
    <OverlayTrigger
      trigger={[]}
      show={showBreakdown}
      placement="left"
      overlay={overlay}
    >
      {(triggerProps) => (
        <span
          {...triggerProps}
          className={styles.differenceTrigger}
          tabIndex={0}
          aria-label={`Show store breakdown for ${formatDate(day.businessDate)}`}
          onMouseEnter={keepBreakdownOpen}
          onMouseLeave={scheduleBreakdownClose}
          onFocus={keepBreakdownOpen}
          onBlur={scheduleBreakdownClose}
        >
          <Badge
            bg={differenceVariant(metric.differencePct)}
            className={styles.readableMetricBadge}
          >
            {validationComparisonText(metric, metric.differenceCents, "money")}
          </Badge>
        </span>
      )}
    </OverlayTrigger>
  );
}

export default function DataValidationDashboard() {
  const [report, setReport] = useState<RustyDataValidationResponse | null>(
    null,
  );
  const [mode, setMode] = useState<ViewMode>("checks");
  const [operationalVisited, setOperationalVisited] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [showTechnicalColumns, setShowTechnicalColumns] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [oloReport, setOloReport] =
    useState<OloPipelineValidationResponse | null>(null);
  const [oloError, setOloError] = useState<string | null>(null);

  const load = useCallback(async (refresh = false) => {
    try {
      refresh ? setRefreshing(true) : setLoading(true);
      setError(null);
      setReport(await getRustyDataValidation(refresh));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load data validation.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    void getOloPipelineValidation()
      .then((value) => {
        if (!active) return;
        setOloReport(value);
        setOloError(null);
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        setOloError(
          loadError instanceof Error
            ? loadError.message
            : "Failed to load Olo pipeline status.",
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const months = useMemo(
    () => [...(report?.months ?? [])].reverse(),
    [report?.months],
  );
  const recentDays = report?.days ?? [];
  const selectedDataset: ValidationDataset | null =
    mode === "operational" ? null : mode;
  const summaryMetric = selectedDataset
    ? (report?.summary[selectedDataset] ?? null)
    : null;
  const rowLabel = selectedDataset === "checks" ? "Checks" : "Item lines";
  const adjustedLabel =
    selectedDataset === "checks" ? "Adjusted Checks" : "Reconciled Items";
  const comparisonScope = report?.comparisonScope ?? EMPTY_COMPARISON_SCOPE;
  const hasComparisonScope = Boolean(report?.comparisonScope);
  const excludedScope = comparisonScope.excluded;
  const includedSourceLabel =
    comparisonScope.includedSources.length > 0
      ? formatSourceList(comparisonScope.includedSources)
      : "Plum and Altametrics";

  const selectMode = (nextMode: ViewMode) => {
    setMode(nextMode);
    if (nextMode === "operational") setOperationalVisited(true);
  };

  return (
    <Fragment>
      <Seo title="Rusty Taco Data Validation" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <h1 className="page-title fw-semibold fs-20 mb-0">
              Rusty Taco Data Validation
            </h1>
          </div>
          <div className="text-muted fs-13">
            {mode === "operational"
              ? "Labor and invoice-purchase source coverage and scorecard eligibility"
              : hasComparisonScope
                ? "Plum and Altametrics POS sales vs AnyConnector and historical POS data"
                : "Daily report vs AnyConnector and historical POS data"}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <DataValidationBrandSwitch activeBrand="rusty_taco" />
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
                aria-controls="validation-overview"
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
                aria-controls="validation-sources"
                onClick={() => setShowSources((value) => !value)}
              >
                <i className="ri-information-line" aria-hidden="true" />
              </Button>
              <Button
                variant="outline-secondary"
                className="btn-icon"
                title="Refresh validation data"
                aria-label="Refresh validation data"
                disabled={loading || refreshing}
                onClick={() => void load(true)}
              >
                {refreshing ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  <i className="ri-refresh-line" aria-hidden="true" />
                )}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {mode !== "operational" && error ? (
        <Alert variant="danger">{error}</Alert>
      ) : null}

      <Card className={`custom-card ${styles.pipelineEntry}`}>
        <Card.Body className={styles.pipelineEntryBody}>
          <div className={styles.pipelineIdentity}>
            <span className={styles.pipelineIcon} aria-hidden="true">
              <i className="ri-route-line" />
            </span>
            <div>
              <div className="d-flex align-items-center gap-2 flex-wrap mb-1">
                <h2 className={styles.pipelineTitle}>Olo Pipeline</h2>
                {oloReport ? (
                  <Badge bg={oloStatusVariant(oloReport.status)}>
                    {oloStatusLabel(oloReport.status)}
                  </Badge>
                ) : oloError ? (
                  <Badge bg="secondary">Unavailable</Badge>
                ) : null}
              </div>
              <span className="text-muted fs-12">
                {oloReport?.statusDetail ??
                  (oloError
                    ? "Pipeline status could not be loaded."
                    : "Loading Raw-to-Bronze status...")}
              </span>
            </div>
          </div>
          <div className={styles.pipelineFacts}>
            <div>
              <span>Raw</span>
              <strong>
                {oloReport
                  ? formatDate(oloReport.freshness.latestRawLandingDate)
                  : "-"}
              </strong>
            </div>
            <div>
              <span>Bronze</span>
              <strong>
                {oloReport
                  ? formatDate(oloReport.freshness.latestBronzeLandingDate)
                  : "-"}
              </strong>
            </div>
            <div>
              <span>Completed issues</span>
              <strong>
                {oloReport
                  ? formatInteger(oloReport.summary.incompleteDates)
                  : "-"}
              </strong>
            </div>
          </div>
          <Link href="/admin/data-validation/olo" passHref legacyBehavior>
            <Button as="a" variant="outline-secondary">
              View details
              <i className="ri-arrow-right-line ms-1" aria-hidden="true" />
            </Button>
          </Link>
        </Card.Body>
      </Card>

      {operationalVisited ? (
        <div hidden={mode !== "operational"}>
          <MetricCoveragePanel brandKey="rusty_taco" />
        </div>
      ) : null}

      {mode === "operational" ? null : loading && !report ? (
        <div className={styles.emptyState}>
          <Spinner animation="border" className="me-2" />
          Loading validation data...
        </div>
      ) : report && summaryMetric && selectedDataset ? (
        <>
          <RustyValidationFreshness report={report} />
          {hasComparisonScope && excludedScope.storeDays > 0 ? (
            <Alert variant="info">
              <div className="d-flex align-items-start gap-2">
                <i className="ri-information-line fs-18" aria-hidden="true" />
                <div>
                  <strong>
                    Activity from {formatSourceList(excludedScope.sources)} is
                    outside this validation comparison
                  </strong>
                  <div className="mt-1">
                    Accuracy and coverage below compare only{" "}
                    {includedSourceLabel} POS sales with independent check and
                    item facts.
                  </div>
                  <div className="mt-1">
                    Excluded: {formatInteger(excludedScope.storeDays)}{" "}
                    store-days ({formatInteger(excludedScope.positiveStoreDays)}{" "}
                    with activity), {formatMoney(excludedScope.netSalesCents)}{" "}
                    in net sales, and{" "}
                    {formatInteger(excludedScope.transactions)} transactions
                    from {formatDate(excludedScope.firstDate)} to{" "}
                    {formatDate(excludedScope.lastDate)}. This activity remains
                    included in operational and fleet reporting but is excluded
                    here because no independent check/item facts are available.
                  </div>
                </div>
              </div>
            </Alert>
          ) : null}

          <Collapse in={showSources}>
            <div id="validation-sources" className={styles.sourceStrip}>
              <div className={styles.sourceItem}>
                {hasComparisonScope ? "Comparable POS" : "Daily report"}
                <strong>{report.definitions.reference}</strong>
              </div>
              {hasComparisonScope ? (
                <div className={styles.sourceItem}>
                  Included sources
                  <strong>{includedSourceLabel} only</strong>
                </div>
              ) : null}
              <div className={styles.sourceItem}>
                Materialized facts
                <strong>
                  {mode === "checks"
                    ? report.definitions.historicalChecks
                    : report.definitions.historicalItems}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Historical range
                <strong>
                  {formatDate(report.range.historicalFirstDate)} -{" "}
                  {formatDate(report.range.historicalLastDate)}
                </strong>
              </div>
              <div className={styles.sourceItem}>
                Adjustment
                <strong>
                  {mode === "items"
                    ? report.definitions.itemReconciliation
                    : "Check net sales"}
                  ; gift card loads and dispatch tips excluded
                </strong>
              </div>
              <div className={`${styles.sourceItem} ms-lg-auto`}>
                Materialized
                <strong>
                  {report.materializedAtUtc
                    ? formatTimestamp(report.materializedAtUtc)
                    : "-"}
                </strong>
              </div>
            </div>
          </Collapse>

          <Card className="custom-card">
            <Card.Header className="d-flex align-items-center justify-content-between gap-2">
              <div>
                <Card.Title className="mb-1">Latest Business Days</Card.Title>
                <span className="text-muted fs-12">
                  {hasComparisonScope
                    ? `Comparable ${includedSourceLabel} POS sales compared with ${adjustedLabel.toLowerCase()}`
                    : `Daily report compared with ${adjustedLabel.toLowerCase()}`}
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
                  className={`mb-0 ${styles.recentTable} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th>Business Date</th>
                      <th className="text-end">
                        {hasComparisonScope ? "Comparable POS" : "Daily Report"}
                      </th>
                      <th className="text-end">{adjustedLabel}</th>
                      <th className="text-end">Difference</th>
                      <th className="text-end">Accuracy</th>
                      <th className="text-end">Coverage</th>
                      <th className="text-end">{rowLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentDays.map((day) => {
                      const metric = metricFor(day, selectedDataset);
                      return (
                        <tr key={day.businessDate}>
                          <td className={styles.monthCell}>
                            {formatDate(day.businessDate)}
                            <span className={styles.subValue}>
                              {day.reference.sources.join(", ") || "No source"}
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatMoney(day.reference.netSalesCents)}
                            <span className={styles.subValue}>
                              {formatInteger(day.reference.transactions)} tx
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            <RustyValidationSalesValue
                              metric={metric}
                              captionClassName={styles.subValue}
                            />
                          </td>
                          <td className={styles.numberCell}>
                            <DifferenceBreakdown
                              day={day}
                              mode={selectedDataset}
                            />
                            {metric.differencePct !== null ? (
                              <span className={styles.subValue}>
                                {validationComparisonText(
                                  metric,
                                  metric.differencePct,
                                  "percent",
                                )}
                              </span>
                            ) : null}
                          </td>
                          <td className={styles.numberCell}>
                            {validationComparisonText(
                              metric,
                              metric.accuracyPct,
                              "percent",
                            )}
                          </td>
                          <td className={styles.numberCell}>
                            {formatPercent(metric.coveragePct, 1)}
                            <span className={styles.subValue}>
                              {formatInteger(metric.coveredPositiveStoreDays)} /{" "}
                              {formatInteger(day.reference.positiveStoreDays)}
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {validationHistoricalRows(metric)}
                          </td>
                        </tr>
                      );
                    })}
                    {recentDays.length === 0 ? (
                      <tr>
                        <td colSpan={7} className={styles.noRows}>
                          No completed business days are available.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>

          <Collapse in={showOverview}>
            <div id="validation-overview" className={styles.overviewSection}>
              <div className={styles.summaryGrid}>
                <SummaryCard
                  label={
                    hasComparisonScope
                      ? "Comparable POS Sales"
                      : "Daily Report Sales"
                  }
                  value={formatMoney(report.summary.referenceSalesCents)}
                  meta={`${formatDate(report.range.referenceFirstDate)} - ${formatDate(
                    report.range.referenceLastDate,
                  )}`}
                />
                <SummaryCard
                  label={`${adjustedLabel} Sales`}
                  value={validationSalesPresentation(summaryMetric).value}
                  meta={validationSalesPresentation(summaryMetric).caption}
                />
                <SummaryCard
                  label="Difference"
                  value={validationComparisonText(
                    summaryMetric,
                    summaryMetric.differenceCents,
                    "money",
                  )}
                  meta={
                    summaryMetric.availability === "complete"
                      ? validationComparisonText(
                          summaryMetric,
                          summaryMetric.differencePct,
                          "percent",
                        )
                      : validationComparisonReason(summaryMetric)
                  }
                />
                <SummaryCard
                  label="Accuracy"
                  value={validationComparisonText(
                    summaryMetric,
                    summaryMetric.accuracyPct,
                    "percent",
                  )}
                  meta={
                    summaryMetric.availability === "complete"
                      ? `${validationComparisonText(summaryMetric, summaryMetric.withinOnePctSalesStoreDayPct, "percent", 1)} of store-days within 1%`
                      : validationComparisonReason(summaryMetric)
                  }
                />
              </div>

              <Card className="custom-card mb-0">
                <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
                  <div>
                    <Card.Title className="mb-1">
                      Monthly {mode === "checks" ? "Check" : "Item"} Validation
                    </Card.Title>
                    <span className="text-muted fs-12">
                      {formatMonth(report.months[0]?.month ?? "")} -{" "}
                      {formatMonth(report.months.at(-1)?.month ?? "")}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant={
                      showTechnicalColumns ? "secondary" : "outline-secondary"
                    }
                    aria-pressed={showTechnicalColumns}
                    onClick={() => setShowTechnicalColumns((value) => !value)}
                  >
                    <i className="ri-settings-3-line me-1" aria-hidden="true" />
                    Technical columns
                  </Button>
                </Card.Header>
                <Card.Body className="p-0">
                  <div className={styles.tableWrap}>
                    <Table
                      hover
                      className={`mb-0 ${styles.table} ${styles.centerMiddleColumns}`}
                    >
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="text-end">
                            {hasComparisonScope
                              ? "Comparable POS"
                              : "Daily Report"}
                          </th>
                          <th className="text-end">{adjustedLabel}</th>
                          <th className="text-end">Difference</th>
                          <th className="text-end">Accuracy</th>
                          <th className="text-end">Coverage</th>
                          {showTechnicalColumns ? (
                            <>
                              <th className="text-end">Original Historical</th>
                              <th className="text-end">{rowLabel}</th>
                            </>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody>
                        {months.map((month) => {
                          const metric = metricFor(month, selectedDataset);
                          const originalSales =
                            validationSalesPresentation(metric).originalValue;
                          return (
                            <tr key={month.month}>
                              <td className={styles.monthCell}>
                                {formatMonth(month.month)}
                                <span className={styles.subValue}>
                                  {month.reference.sources.join(", ") ||
                                    "Historical only"}
                                </span>
                              </td>
                              <td className={styles.numberCell}>
                                {formatMoney(month.reference.netSalesCents)}
                                <span className={styles.subValue}>
                                  {formatInteger(month.reference.transactions)}{" "}
                                  tx
                                </span>
                              </td>
                              <td className={styles.numberCell}>
                                <RustyValidationSalesValue
                                  metric={metric}
                                  captionClassName={styles.subValue}
                                />
                              </td>
                              <td className={styles.numberCell}>
                                <Badge
                                  bg={differenceVariant(metric.differencePct)}
                                  className={styles.readableMetricBadge}
                                >
                                  {validationComparisonText(
                                    metric,
                                    metric.differenceCents,
                                    "money",
                                  )}
                                </Badge>
                                {metric.differencePct !== null ? (
                                  <span className={styles.subValue}>
                                    {validationComparisonText(
                                      metric,
                                      metric.differencePct,
                                      "percent",
                                    )}
                                  </span>
                                ) : null}
                              </td>
                              <td className={styles.numberCell}>
                                {validationComparisonText(
                                  metric,
                                  metric.accuracyPct,
                                  "percent",
                                )}
                                <span className={styles.subValue}>
                                  {metric.availability === "complete"
                                    ? `${validationComparisonText(metric, metric.withinOnePctSalesStoreDayPct, "percent", 1)} within 1%`
                                    : validationComparisonReason(metric)}
                                </span>
                              </td>
                              <td className={styles.numberCell}>
                                {formatPercent(metric.coveragePct, 1)}
                                <span className={styles.subValue}>
                                  {formatInteger(
                                    metric.coveredPositiveStoreDays,
                                  )}{" "}
                                  /{" "}
                                  {formatInteger(
                                    month.reference.positiveStoreDays,
                                  )}
                                </span>
                              </td>
                              {showTechnicalColumns ? (
                                <>
                                  <td className={styles.numberCell}>
                                    {originalSales}
                                    <span className={styles.subValue}>
                                      {formatInteger(
                                        metric.historicalStoreDays,
                                      )}{" "}
                                      source days
                                    </span>
                                  </td>
                                  <td className={styles.numberCell}>
                                    {validationHistoricalRows(metric)}
                                  </td>
                                </>
                              ) : null}
                            </tr>
                          );
                        })}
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
