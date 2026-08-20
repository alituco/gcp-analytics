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
  Card,
  Collapse,
  Spinner,
  Table,
} from "react-bootstrap";

import { getOloPosReconciliation } from "../api/dataValidationApi";
import type {
  OloPipelineStatus,
  OloPosReconciliationDay,
  OloPosReconciliationResponse,
} from "../api/types";
import styles from "./OloPipelineValidationDashboard.module.css";

const moneyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const percentFormatter = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function formatMoney(cents: number): string {
  return moneyFormatter.format(cents / 100);
}

function formatInteger(value: number): string {
  return integerFormatter.format(value);
}

function formatPercent(value: number | null): string {
  return value === null ? "-" : `${percentFormatter.format(value)}%`;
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

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function statusVariant(
  status: OloPipelineStatus,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "healthy") return "success";
  if (status === "pending") return "warning";
  if (status === "review") return "danger";
  return "secondary";
}

function statusLabel(status: OloPipelineStatus): string {
  if (status === "healthy") return "Healthy";
  if (status === "pending") return "Pending";
  if (status === "review") return "Review required";
  return "No data";
}

function channelLabel(channel: string): string {
  const labels: Record<string, string> = {
    doordash: "DoorDash",
    ezcater_delivery: "ezCater delivery",
    ezcater_pickup: "ezCater pickup",
    grubhub: "Grubhub",
    olo_curbside: "Olo curbside",
    olo_dispatch: "Olo dispatch",
    olo_pickup: "Olo pickup",
    postmates: "Postmates",
    uber: "Uber",
  };
  return labels[channel] ?? channel;
}

function exceptions(day: OloPosReconciliationDay): number {
  return day.ambiguousOrders + day.oloOnly + day.posOnly;
}

function SummaryItem({
  label,
  value,
  meta,
}: {
  label: string;
  value: string;
  meta: string;
}) {
  return (
    <div className={styles.summaryItem}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{meta}</small>
    </div>
  );
}

export default function OloPosReconciliationPanel() {
  const [report, setReport] = useState<OloPosReconciliationResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());

  const load = useCallback(async (refresh = false, days = 7) => {
    try {
      refresh ? setRefreshing(true) : setLoading(true);
      setError(null);
      setReport(await getOloPosReconciliation(refresh, days));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load Olo/POS reconciliation.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleDays = useMemo(() => {
    if (!report) return [];
    const selected = showOverview ? report.days : report.days.slice(0, 7);
    return issuesOnly
      ? selected.filter((day) => day.status !== "healthy")
      : selected;
  }, [issuesOnly, report, showOverview]);

  const toggleDate = (businessDate: string) => {
    setExpandedDates((current) => {
      const next = new Set(current);
      next.has(businessDate)
        ? next.delete(businessDate)
        : next.add(businessDate);
      return next;
    });
  };

  if (loading && !report) {
    return (
      <div className={styles.emptyState}>
        <Spinner animation="border" className="me-2" />
        Loading Olo/POS reconciliation...
      </div>
    );
  }

  return (
    <>
      {error ? <Alert variant="danger">{error}</Alert> : null}
      {report ? (
        <>
          <div className={styles.viewToolbar}>
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <Button
                variant={showOverview ? "secondary" : "outline-secondary"}
                aria-pressed={showOverview}
                disabled={loading || refreshing}
                onClick={() => {
                  const next = !showOverview;
                  setShowOverview(next);
                  setIssuesOnly(false);
                  void load(false, next ? 35 : 7);
                }}
              >
                {loading ? (
                  <Spinner animation="border" size="sm" className="me-1" />
                ) : (
                  <i className="ri-calendar-line me-1" aria-hidden="true" />
                )}
                {showOverview ? "Latest 7" : "35-day overview"}
              </Button>
              {showOverview ? (
                <Button
                  variant={issuesOnly ? "secondary" : "outline-secondary"}
                  aria-pressed={issuesOnly}
                  onClick={() => setIssuesOnly((value) => !value)}
                >
                  <i className="ri-filter-3-line me-1" aria-hidden="true" />
                  Issues only
                </Button>
              ) : null}
            </div>
            <div className="d-flex align-items-center gap-2">
              <Button
                variant={showRules ? "secondary" : "outline-secondary"}
                className="btn-icon"
                title="Matching rules and data sources"
                aria-label="Matching rules and data sources"
                aria-expanded={showRules}
                onClick={() => setShowRules((value) => !value)}
              >
                <i className="ri-information-line" aria-hidden="true" />
              </Button>
              <Button
                variant="outline-secondary"
                className="btn-icon"
                title="Refresh Olo/POS reconciliation"
                aria-label="Refresh Olo/POS reconciliation"
                disabled={loading || refreshing}
                onClick={() => void load(true, showOverview ? 35 : 7)}
              >
                {refreshing ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  <i className="ri-refresh-line" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>

          {loading ? (
            <div
              className={styles.loadingNotice}
              role="status"
              aria-live="polite"
            >
              <Spinner animation="border" size="sm" />
              <span>
                Loading {showOverview ? "35-day overview" : "latest 7 days"}
                ...
              </span>
            </div>
          ) : null}

          <Collapse in={showRules}>
            <div
              className={`${styles.sourceStrip} ${loading ? styles.loadingData : ""}`}
            >
              <div>
                Olo source
                <strong>{report.definitions.oloSource}</strong>
              </div>
              <div>
                POS source
                <strong>{report.definitions.posSource}</strong>
              </div>
              <div>
                Exact match
                <strong>{report.definitions.exactMatch}</strong>
              </div>
              <div>
                Unique fallback
                <strong>{report.definitions.inferredMatch}</strong>
              </div>
            </div>
          </Collapse>

          <div
            className={`${styles.statusBand} ${loading ? styles.loadingData : ""}`}
          >
            <div className={styles.statusLead}>
              <Badge bg={statusVariant(report.status)}>
                {statusLabel(report.status)}
              </Badge>
              <span>{report.statusDetail}</span>
            </div>
            <span className={styles.generatedAt}>
              Queried {formatTimestamp(report.queriedAtUtc)}
            </span>
          </div>

          <div
            className={`${styles.summaryGrid} ${loading ? styles.loadingData : ""}`}
          >
            <SummaryItem
              label="Match Coverage"
              value={formatPercent(report.summary.matchRatePct)}
              meta={`${formatInteger(report.summary.exactMatches)} exact · ${formatInteger(report.summary.inferredMatches)} inferred`}
            />
            <SummaryItem
              label="Olo Comparable Sales"
              value={formatMoney(report.summary.oloSalesCents)}
              meta={`${formatInteger(report.summary.oloOrders)} logical orders`}
            />
            <SummaryItem
              label="POS Net Sales"
              value={formatMoney(report.summary.posSalesCents)}
              meta={`${formatInteger(report.summary.posChecks)} checks`}
            />
            <SummaryItem
              label="Completed Issues"
              value={formatInteger(report.summary.completedIssueDates)}
              meta={`Through ${formatDate(report.range.completedThroughDate)}`}
            />
          </div>

          <Card
            className={`custom-card mb-0 ${loading ? styles.loadingData : ""}`}
            aria-busy={loading}
          >
            <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
              <div>
                <Card.Title className="mb-1">
                  {showOverview
                    ? "Business Date Overview"
                    : "Latest Business Dates"}
                </Card.Title>
                <span className="text-muted fs-12">
                  Olo comparable sales / matching POS channel net sales
                </span>
              </div>
              <Badge bg="light" text="dark">
                {formatDate(report.range.startDate)} -{" "}
                {formatDate(report.range.endDate)}
              </Badge>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.tableWrap}>
                <Table
                  hover
                  className={`mb-0 ${styles.reconciliationTable} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th>Business Date</th>
                      <th>Status</th>
                      <th className="text-end">Olo Orders</th>
                      <th className="text-end">POS Checks</th>
                      <th className="text-end">Match</th>
                      <th className="text-end">Olo Sales</th>
                      <th className="text-end">POS Sales</th>
                      <th className="text-end">Delta</th>
                      <th className="text-end">Exceptions</th>
                      <th aria-label="Details" />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDays.map((day) => {
                      const expanded = expandedDates.has(day.businessDate);
                      return (
                        <Fragment key={day.businessDate}>
                          <tr>
                            <td className={styles.dateCell}>
                              {formatDate(day.businessDate)}
                            </td>
                            <td>
                              <Badge bg={statusVariant(day.status)}>
                                {statusLabel(day.status)}
                              </Badge>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.oloOrders)}
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.posChecks)}
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(day.matchRatePct)}
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.oloSalesCents)}
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.posSalesCents)}
                            </td>
                            <td className={styles.numberCell}>
                              <span
                                className={
                                  day.differenceCents === 0
                                    ? styles.matchValue
                                    : styles.mismatchValue
                                }
                              >
                                {formatMoney(day.differenceCents)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {exceptions(day) === 0 ? (
                                <span className={styles.matchValue}>0</span>
                              ) : (
                                <span className={styles.mismatchValue}>
                                  {formatInteger(exceptions(day))}
                                </span>
                              )}
                            </td>
                            <td className={styles.detailCell}>
                              <Button
                                variant="outline-secondary"
                                size="sm"
                                className="btn-icon"
                                title={
                                  expanded ? "Hide details" : "Show details"
                                }
                                aria-label={
                                  expanded
                                    ? `Hide ${day.businessDate} details`
                                    : `Show ${day.businessDate} details`
                                }
                                aria-expanded={expanded}
                                onClick={() => toggleDate(day.businessDate)}
                              >
                                <i
                                  className={
                                    expanded
                                      ? "ri-arrow-up-s-line"
                                      : "ri-arrow-down-s-line"
                                  }
                                  aria-hidden="true"
                                />
                              </Button>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className={styles.detailRow}>
                              <td colSpan={10}>
                                <Table
                                  responsive
                                  size="sm"
                                  className={`mb-0 ${styles.channelTable} ${styles.centerMiddleColumns}`}
                                >
                                  <thead>
                                    <tr>
                                      <th>Channel</th>
                                      <th className="text-end">Olo</th>
                                      <th className="text-end">POS</th>
                                      <th className="text-end">Exact</th>
                                      <th className="text-end">Inferred</th>
                                      <th className="text-end">Olo only</th>
                                      <th className="text-end">POS only</th>
                                      <th className="text-end">Delta</th>
                                      <th>Store exceptions</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.channels.map((channel) => {
                                      const storeExceptions = channel.stores
                                        .filter(
                                          (store) =>
                                            store.ambiguousOrders > 0 ||
                                            store.oloOnly > 0 ||
                                            store.posOnly > 0 ||
                                            store.differenceCents !== 0,
                                        )
                                        .map((store) => `#${store.storeId}`);
                                      return (
                                        <tr key={channel.channel}>
                                          <td>
                                            {channelLabel(channel.channel)}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(channel.oloOrders)}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(channel.posChecks)}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(
                                              channel.exactMatches,
                                            )}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(
                                              channel.inferredMatches,
                                            )}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(channel.oloOnly)}
                                          </td>
                                          <td className="text-end">
                                            {formatInteger(channel.posOnly)}
                                          </td>
                                          <td className="text-end">
                                            {formatMoney(
                                              channel.differenceCents,
                                            )}
                                          </td>
                                          <td>
                                            {storeExceptions.length > 0
                                              ? storeExceptions.join(", ")
                                              : "-"}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </Table>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                    {visibleDays.length === 0 ? (
                      <tr>
                        <td colSpan={10} className={styles.noRows}>
                          No business dates match this view.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>
        </>
      ) : null}
    </>
  );
}
