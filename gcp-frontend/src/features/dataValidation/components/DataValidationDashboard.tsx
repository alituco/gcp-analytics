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
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import { getRustyDataValidation } from "../api/dataValidationApi";
import type {
  DataValidationMonth,
  RustyDataValidationResponse,
  ValidationMetric,
} from "../api/types";
import styles from "./DataValidationDashboard.module.css";

type ViewMode = "checks" | "items";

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
  month: DataValidationMonth,
  mode: ViewMode,
): ValidationMetric {
  return mode === "checks" ? month.checks : month.items;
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

export default function DataValidationDashboard() {
  const [report, setReport] = useState<RustyDataValidationResponse | null>(
    null,
  );
  const [mode, setMode] = useState<ViewMode>("checks");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const months = useMemo(
    () => [...(report?.months ?? [])].reverse(),
    [report?.months],
  );
  const summaryMetric = report?.summary[mode] ?? null;
  const rowLabel = mode === "checks" ? "Checks" : "Item lines";

  return (
    <Fragment>
      <Seo title="Data Validation" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <h1 className="page-title fw-semibold fs-20 mb-0">
              Data Validation
            </h1>
            <Badge bg="dark">Rusty Taco</Badge>
          </div>
          <div className="text-muted fs-13">
            Daily report vs AnyConnector and historical POS data
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          <ButtonGroup aria-label="Validation dataset">
            <Button
              variant={mode === "checks" ? "primary" : "outline-secondary"}
              onClick={() => setMode("checks")}
            >
              Check Summaries
            </Button>
            <Button
              variant={mode === "items" ? "primary" : "outline-secondary"}
              onClick={() => setMode("items")}
            >
              Items
            </Button>
          </ButtonGroup>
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
        </div>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loading && !report ? (
        <div className={styles.emptyState}>
          <Spinner animation="border" className="me-2" />
          Loading validation data...
        </div>
      ) : report && summaryMetric ? (
        <>
          <div className={styles.summaryGrid}>
            <SummaryCard
              label="Daily Report Sales"
              value={formatMoney(report.summary.referenceSalesCents)}
              meta={`${formatDate(report.range.referenceFirstDate)} - ${formatDate(
                report.range.referenceLastDate,
              )}`}
            />
            <SummaryCard
              label={`Adjusted ${mode === "checks" ? "Check" : "Item"} Sales`}
              value={formatMoney(summaryMetric.adjustedSalesCents)}
              meta={`Original ${formatMoney(summaryMetric.originalSalesCents)}`}
            />
            <SummaryCard
              label="Difference"
              value={formatMoney(summaryMetric.differenceCents)}
              meta={formatPercent(summaryMetric.differencePct, 3)}
            />
            <SummaryCard
              label="Accuracy"
              value={formatPercent(summaryMetric.accuracyPct, 3)}
              meta={`${formatPercent(
                summaryMetric.withinOnePctSalesStoreDayPct,
                1,
              )} of store-days within 1%`}
            />
          </div>

          <div className={styles.sourceStrip}>
            <div className={styles.sourceItem}>
              Daily report
              <strong>{report.definitions.reference}</strong>
            </div>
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
              <strong>Gift card loads excluded; dispatch tips retained</strong>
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

          <Card className="custom-card">
            <Card.Header className="d-flex align-items-center justify-content-between gap-2">
              <Card.Title className="mb-0">
                Monthly {mode === "checks" ? "Check Summary" : "Item"}{" "}
                Validation
              </Card.Title>
              <Badge bg="light" text="dark">
                {formatMonth(report.months[0]?.month ?? "")} -{" "}
                {formatMonth(report.months.at(-1)?.month ?? "")}
              </Badge>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.tableWrap}>
                <Table hover className={`mb-0 ${styles.table}`}>
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th className="text-end">Daily Report</th>
                      <th className="text-end">Adjusted Historical</th>
                      <th className="text-end">Difference</th>
                      <th className="text-end">Accuracy</th>
                      <th className="text-end">Coverage</th>
                      <th className="text-end">Original Historical</th>
                      <th className="text-end">{rowLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((month) => {
                      const metric = metricFor(month, mode);
                      const adjustedSales = month.reference.available
                        ? metric.adjustedSalesCents
                        : metric.historicalAdjustedSalesCents;
                      const originalSales = month.reference.available
                        ? metric.originalSalesCents
                        : metric.historicalOriginalSalesCents;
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
                              {formatInteger(month.reference.transactions)} tx
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatMoney(adjustedSales)}
                            <span className={styles.subValue}>
                              {month.reference.available
                                ? `${formatInteger(
                                    metric.comparableStoreDays,
                                  )} matched days`
                                : `${formatInteger(
                                    metric.historicalStoreDays,
                                  )} source days`}
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            <Badge bg={differenceVariant(metric.differencePct)}>
                              {formatMoney(metric.differenceCents)}
                            </Badge>
                            <span className={styles.subValue}>
                              {formatPercent(metric.differencePct, 3)}
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatPercent(metric.accuracyPct, 3)}
                            <span className={styles.subValue}>
                              {formatPercent(
                                metric.withinOnePctSalesStoreDayPct,
                                1,
                              )}{" "}
                              within 1%
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatPercent(metric.coveragePct, 1)}
                            <span className={styles.subValue}>
                              {formatInteger(metric.coveredPositiveStoreDays)} /{" "}
                              {formatInteger(month.reference.positiveStoreDays)}
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatMoney(originalSales)}
                            <span className={styles.subValue}>
                              {formatInteger(metric.historicalStoreDays)} source
                              days
                            </span>
                          </td>
                          <td className={styles.numberCell}>
                            {formatInteger(metric.historicalRows)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>
        </>
      ) : null}
    </Fragment>
  );
}
