import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, Card, Spinner, Table } from "react-bootstrap";

import type {
  MetricReliability,
  MetricReliabilityStatus,
} from "../../dataQuality/types";
import { getMetricCoverage } from "../api/dataValidationApi";
import type {
  MetricCoverageResponse,
  MetricCoverageSummary,
} from "../api/types";
import styles from "./DataValidationDashboard.module.css";

type BrandKey = "rusty_taco" | "dunn_brothers";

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
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function formatSource(value: string | null): string {
  if (!value) return "-";
  if (value === "plum_pos") return "Plum";
  if (value === "toast_pos") return "Toast";
  if (value === "altametrics") return "Altametrics";
  return value;
}

function statusLabel(status: MetricReliabilityStatus): string {
  switch (status) {
    case "complete":
      return "Complete";
    case "partial":
      return "Partial";
    case "insufficient":
      return "Insufficient";
    case "missing":
      return "Missing";
    case "stale":
      return "Stale";
    case "suspect_zero":
      return "Suspect zero";
    case "unverified":
      return "Unverified";
    case "not_connected":
      return "Not connected";
    case "not_supported":
      return "Not supported";
    case "not_applicable":
      return "Not applicable";
    default:
      return status;
  }
}

function statusVariant(
  status: MetricReliabilityStatus,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "complete") return "success";
  if (status === "partial" || status === "stale") return "warning";
  if (
    status === "insufficient" ||
    status === "missing" ||
    status === "suspect_zero"
  ) {
    return "danger";
  }
  return "secondary";
}

function summaryValue(summary: MetricCoverageSummary): string {
  if (summary.expectedStores > 0) {
    return `${summary.byQualityStatus.complete}/${summary.expectedStores}`;
  }
  if (summary.byAvailability.not_supported > 0) return "Not supported";
  if (summary.byAvailability.not_connected > 0) return "Not connected";
  return "No expected stores";
}

function summaryMeta(summary: MetricCoverageSummary): string {
  const issues = [
    summary.byQualityStatus.partial > 0
      ? `${summary.byQualityStatus.partial} partial`
      : null,
    summary.byQualityStatus.insufficient > 0
      ? `${summary.byQualityStatus.insufficient} insufficient`
      : null,
    summary.byQualityStatus.missing > 0
      ? `${summary.byQualityStatus.missing} missing`
      : null,
    summary.byQualityStatus.stale > 0
      ? `${summary.byQualityStatus.stale} stale`
      : null,
    summary.byQualityStatus.suspect_zero > 0
      ? `${summary.byQualityStatus.suspect_zero} suspect zero`
      : null,
    summary.byQualityStatus.unverified > 0
      ? `${summary.byQualityStatus.unverified} unverified`
      : null,
    summary.byAvailability.not_connected > 0
      ? `${summary.byAvailability.not_connected} not connected`
      : null,
    summary.byAvailability.not_supported > 0
      ? `${summary.byAvailability.not_supported} not supported`
      : null,
    summary.byAvailability.not_applicable > 0
      ? `${summary.byAvailability.not_applicable} not applicable`
      : null,
  ].filter((value): value is string => value !== null);
  return issues.length > 0
    ? issues.join(" · ")
    : `${summary.benchmarkEligibleStores} benchmark eligible`;
}

function coverageText(reliability: MetricReliability): string {
  if (reliability.expectedUnits <= 0) return "No expected units";
  const pct =
    reliability.coveragePct === null
      ? "-"
      : `${reliability.coveragePct.toFixed(1)}%`;
  return `${reliability.validUnits}/${reliability.expectedUnits} valid · ${pct}`;
}

function MetricCell({
  reliability,
  invoice,
}: {
  reliability: MetricReliability;
  invoice?: boolean;
}) {
  return (
    <div>
      <Badge bg={statusVariant(reliability.qualityStatus)}>
        {statusLabel(reliability.qualityStatus)}
      </Badge>
      <span className={styles.subValue}>{coverageText(reliability)}</span>
      <span className={styles.subValue}>
        Source {formatSource(reliability.expectedSource)} · through{" "}
        {formatDate(reliability.freshThroughDate)} ·{" "}
        {reliability.finalityStatus === "final" ? "Final" : "Provisional"}
      </span>
      {reliability.valueState === "verified_zero" ? (
        <span className={styles.subValue}>Value state: verified zero</span>
      ) : reliability.valueState === "unverified_zero" ? (
        <span className={styles.subValue}>Value state: unverified zero</span>
      ) : null}
      {invoice && reliability.invoiceActivity ? (
        <span className={styles.subValue}>
          {reliability.invoiceActivity.coveredWindowCount}/
          {reliability.invoiceActivity.evaluatedWindowCount} rolling{" "}
          {reliability.invoiceActivity.activityWindowDays}-day windows ·{" "}
          {reliability.invoiceActivity.invoiceCount} invoices
        </span>
      ) : null}
      {reliability.reason ? (
        <span className={styles.subValue}>{reliability.reason}</span>
      ) : null}
    </div>
  );
}

export default function MetricCoveragePanel({
  brandKey,
}: {
  brandKey: BrandKey;
}) {
  const [report, setReport] = useState<MetricCoverageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await getMetricCoverage({ brandKey, windowDays: 28 }));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Metric coverage could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [brandKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const stores = useMemo(() => {
    const statusRank = (status: MetricReliabilityStatus) => {
      if (status === "missing" || status === "suspect_zero") return 0;
      if (status === "insufficient" || status === "partial") return 1;
      if (status === "stale" || status === "unverified") return 2;
      if (status === "not_connected" || status === "not_supported") return 3;
      return 4;
    };
    return [...(report?.stores ?? [])].sort(
      (left, right) =>
        Math.min(
          statusRank(left.labor.qualityStatus),
          statusRank(left.invoicePurchases.qualityStatus),
        ) -
          Math.min(
            statusRank(right.labor.qualityStatus),
            statusRank(right.invoicePurchases.qualityStatus),
          ) || left.storeName.localeCompare(right.storeName),
    );
  }, [report?.stores]);

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-start justify-content-between gap-3 flex-wrap">
        <div>
          <Card.Title className="mb-1">Operational Metric Coverage</Card.Title>
          <span className="text-muted fs-12">
            {report
              ? `Trailing 28 calendar days, ${formatDate(report.range.startDate)}–${formatDate(report.range.endDate)}. `
              : "Trailing 28 calendar days through the latest completed business date. "}
            Missing, unsupported, and genuine zero are separate states.
          </span>
        </div>
        <div className="d-flex align-items-center gap-2">
          {report ? (
            <span className="text-muted fs-12">
              Evaluated {formatTimestamp(report.generatedAtUtc)}
            </span>
          ) : null}
          <Button
            size="sm"
            variant="outline-secondary"
            disabled={loading}
            onClick={load}
          >
            {loading ? <Spinner size="sm" className="me-1" /> : null}
            Refresh coverage
          </Button>
        </div>
      </Card.Header>
      <Card.Body>
        {loading && !report ? (
          <div className="d-flex align-items-center gap-2 text-muted">
            <Spinner size="sm" /> Loading labor and invoice coverage…
          </div>
        ) : null}
        {error ? (
          <Alert variant="warning" className="mb-0">
            <div className="d-flex align-items-center justify-content-between gap-3">
              <span>
                {report
                  ? `Coverage refresh failed: ${error}. The last successful result remains shown.`
                  : `Labor and invoice coverage is unavailable: ${error}. Checks and Items remain available in their tabs.`}
              </span>
              <Button size="sm" variant="outline-secondary" onClick={load}>
                Retry
              </Button>
            </div>
          </Alert>
        ) : null}
        {report ? (
          <>
            <div className={`${styles.summaryGrid} mb-3`}>
              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>Labor coverage</span>
                <span className={styles.summaryValue}>
                  {summaryValue(report.summary.labor)}
                </span>
                <span className={styles.summaryMeta}>
                  {summaryMeta(report.summary.labor)}
                </span>
              </div>
              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>
                  Invoice-purchases coverage
                </span>
                <span className={styles.summaryValue}>
                  {summaryValue(report.summary.invoicePurchases)}
                </span>
                <span className={styles.summaryMeta}>
                  {summaryMeta(report.summary.invoicePurchases)}
                </span>
              </div>
              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>Benchmark eligible</span>
                <span className={styles.summaryValue}>
                  {report.summary.labor.benchmarkEligibleStores} labor
                </span>
                <span className={styles.summaryMeta}>
                  {report.summary.invoicePurchases.benchmarkEligibleStores}{" "}
                  invoice-purchases stores
                </span>
              </div>
              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>Invoice rule</span>
                <span className={styles.summaryValue}>
                  1 per{" "}
                  {report.policies.invoicePurchases.invoiceActivityWindowDays ??
                    14}{" "}
                  days
                </span>
                <span className={styles.summaryMeta}>
                  Every rolling{" "}
                  {report.policies.invoicePurchases.invoiceActivityWindowDays ??
                    14}
                  -calendar-day window must contain an active, non-no-data
                  invoice header
                </span>
              </div>
            </div>
            <div className={styles.recentTableWrap}>
              <Table hover className={`mb-0 ${styles.recentTable}`}>
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Labor</th>
                    <th>Invoice Purchases</th>
                    <th>Benchmark Use</th>
                  </tr>
                </thead>
                <tbody>
                  {stores.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 text-center text-muted">
                        No stores are configured for this brand and date range.
                      </td>
                    </tr>
                  ) : null}
                  {stores.map((store) => (
                    <tr key={store.storeId}>
                      <td className={styles.monthCell}>
                        {store.storeName}
                        <span className={styles.subValue}>
                          #{store.storeKey || store.storeIdNum || store.storeId}
                        </span>
                      </td>
                      <td>
                        <MetricCell reliability={store.labor} />
                      </td>
                      <td>
                        <MetricCell
                          reliability={store.invoicePurchases}
                          invoice
                        />
                      </td>
                      <td>
                        <strong>
                          {store.labor.benchmarkEligible
                            ? "Labor eligible"
                            : "Labor withheld"}
                        </strong>
                        <span className={styles.subValue}>
                          {store.invoicePurchases.benchmarkEligible
                            ? "Purchases eligible"
                            : "Purchases withheld"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          </>
        ) : null}
      </Card.Body>
    </Card>
  );
}
