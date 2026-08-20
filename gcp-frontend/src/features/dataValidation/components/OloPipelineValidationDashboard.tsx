import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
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
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import { getOloPipelineValidation } from "../api/dataValidationApi";
import type {
  OloPipelineStatus,
  OloPipelineValidationDay,
  OloPipelineValidationResponse,
} from "../api/types";
import styles from "./OloPipelineValidationDashboard.module.css";
import OloPosReconciliationPanel from "./OloPosReconciliationPanel";

const moneyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function formatMoney(cents: number): string {
  return moneyFormatter.format(cents / 100);
}

function formatInteger(value: number): string {
  return integerFormatter.format(value);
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
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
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

function isIssue(day: OloPipelineValidationDay): boolean {
  return day.status !== "healthy";
}

function CountPair({ expected, actual }: { expected: number; actual: number }) {
  const matches = expected === actual;
  return (
    <span className={matches ? styles.matchValue : styles.mismatchValue}>
      {formatInteger(expected)} / {formatInteger(actual)}
    </span>
  );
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

export default function OloPipelineValidationDashboard() {
  const [activeView, setActiveView] = useState<"pipeline" | "pos">("pipeline");
  const [report, setReport] = useState<OloPipelineValidationResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());

  const load = useCallback(async (refresh = false) => {
    try {
      refresh ? setRefreshing(true) : setLoading(true);
      setError(null);
      setReport(await getOloPipelineValidation(refresh));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load Olo pipeline validation.",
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
    const selected = showOverview ? report.days : report.days.slice(0, 5);
    return issuesOnly ? selected.filter(isIssue) : selected;
  }, [issuesOnly, report, showOverview]);

  const toggleDate = (landingDate: string) => {
    setExpandedDates((current) => {
      const next = new Set(current);
      next.has(landingDate) ? next.delete(landingDate) : next.add(landingDate);
      return next;
    });
  };

  return (
    <Fragment>
      <Seo title="Olo Data Validation" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <h1 className="page-title fw-semibold fs-20 mb-0">
              Olo Data Validation
            </h1>
            <Badge bg="dark">Rusty Taco</Badge>
            {activeView === "pipeline" && report ? (
              <Badge bg={statusVariant(report.status)}>
                {statusLabel(report.status)}
              </Badge>
            ) : null}
          </div>
          <div className="text-muted fs-13">
            {activeView === "pipeline"
              ? "Raw webhook events reconciled to canonical Bronze entities"
              : "Olo orders reconciled to matching AnyConnector POS channels"}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <ButtonGroup aria-label="Olo validation view">
            <Button
              variant={
                activeView === "pipeline" ? "secondary" : "outline-secondary"
              }
              aria-pressed={activeView === "pipeline"}
              onClick={() => setActiveView("pipeline")}
            >
              Pipeline Health
            </Button>
            <Button
              variant={activeView === "pos" ? "secondary" : "outline-secondary"}
              aria-pressed={activeView === "pos"}
              onClick={() => setActiveView("pos")}
            >
              Olo vs POS
            </Button>
          </ButtonGroup>
          <Link href="/admin/data-validation" passHref legacyBehavior>
            <Button as="a" variant="outline-secondary">
              <i className="ri-arrow-left-line me-1" aria-hidden="true" />
              Data Validation
            </Button>
          </Link>
          {activeView === "pipeline" ? (
            <Button
              variant={showOverview ? "secondary" : "outline-secondary"}
              aria-pressed={showOverview}
              onClick={() => {
                setShowOverview((value) => !value);
                setIssuesOnly(false);
              }}
            >
              <i className="ri-calendar-line me-1" aria-hidden="true" />
              {showOverview ? "Latest 5" : "35-day overview"}
            </Button>
          ) : null}
          {activeView === "pipeline" && showOverview ? (
            <Button
              variant={issuesOnly ? "secondary" : "outline-secondary"}
              aria-pressed={issuesOnly}
              onClick={() => setIssuesOnly((value) => !value)}
            >
              <i className="ri-filter-3-line me-1" aria-hidden="true" />
              Issues only
            </Button>
          ) : null}
          {activeView === "pipeline" ? (
            <Button
              variant={showSources ? "secondary" : "outline-secondary"}
              className="btn-icon"
              title="Data sources and comparison rules"
              aria-label="Data sources and comparison rules"
              aria-expanded={showSources}
              aria-controls="olo-validation-sources"
              onClick={() => setShowSources((value) => !value)}
            >
              <i className="ri-information-line" aria-hidden="true" />
            </Button>
          ) : null}
          {activeView === "pipeline" ? (
            <Button
              variant="outline-secondary"
              className="btn-icon"
              title="Refresh Olo validation"
              aria-label="Refresh Olo validation"
              disabled={loading || refreshing}
              onClick={() => void load(true)}
            >
              {refreshing ? (
                <Spinner animation="border" size="sm" />
              ) : (
                <i className="ri-refresh-line" aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </div>
      </div>

      {activeView === "pos" ? <OloPosReconciliationPanel /> : null}

      {activeView === "pipeline" && error ? (
        <Alert variant="danger">{error}</Alert>
      ) : null}

      {activeView === "pipeline" && loading && !report ? (
        <div className={styles.emptyState}>
          <Spinner animation="border" className="me-2" />
          Loading Olo pipeline validation...
        </div>
      ) : activeView === "pipeline" && report ? (
        <>
          <Collapse in={showSources}>
            <div id="olo-validation-sources" className={styles.sourceStrip}>
              <div>
                Raw events
                <strong>{report.definitions.raw}</strong>
              </div>
              <div>
                Canonical orders
                <strong>{report.definitions.bronzeOrders}</strong>
              </div>
              <div>
                Entity tables
                <strong>Items, modifiers, and payments</strong>
              </div>
              <div>
                Comparison
                <strong>{report.definitions.comparison}</strong>
              </div>
            </div>
          </Collapse>

          <div className={styles.statusBand}>
            <div className={styles.statusLead}>
              <Badge bg={statusVariant(report.status)}>
                {statusLabel(report.status)}
              </Badge>
              <span>{report.statusDetail}</span>
            </div>
            <span className={styles.generatedAt}>
              Updated {formatTimestamp(report.generatedAtUtc)}
            </span>
          </div>

          <div className={styles.summaryGrid}>
            <SummaryItem
              label="Latest Raw"
              value={formatDate(report.freshness.latestRawLandingDate)}
              meta={formatTimestamp(report.freshness.latestRawArrivalUtc)}
            />
            <SummaryItem
              label="Latest Bronze"
              value={formatDate(report.freshness.latestBronzeLandingDate)}
              meta={formatTimestamp(report.freshness.latestBronzeProcessedUtc)}
            />
            <SummaryItem
              label="Completed Issues"
              value={formatInteger(report.summary.incompleteDates)}
              meta={`Through ${formatDate(report.range.completedThroughDate)}`}
            />
            <SummaryItem
              label="Pending Orders"
              value={formatInteger(
                report.days
                  .filter((day) => day.status === "pending")
                  .reduce((total, day) => total + day.missingOrders, 0),
              )}
              meta="Recent landing dates"
            />
          </div>

          <Card className="custom-card mb-0">
            <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
              <div>
                <Card.Title className="mb-1">
                  {showOverview
                    ? "Landing Date Overview"
                    : "Latest Landing Dates"}
                </Card.Title>
                <span className="text-muted fs-12">
                  Raw selected source / Bronze canonical result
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
                  className={`mb-0 ${styles.table} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th>Landing Date</th>
                      <th>Status</th>
                      <th className="text-end">Raw Events</th>
                      <th className="text-end">Bronze Orders</th>
                      <th className="text-end">Missing</th>
                      <th className="text-end">Subtotal Delta</th>
                      <th className="text-end">Items</th>
                      <th className="text-end">Modifiers</th>
                      <th className="text-end">Payments</th>
                      <th className="text-end">Mapping</th>
                      <th aria-label="Details" />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDays.map((day) => {
                      const expanded = expandedDates.has(day.landingDate);
                      return (
                        <Fragment key={day.landingDate}>
                          <tr>
                            <td className={styles.dateCell}>
                              {formatDate(day.landingDate)}
                            </td>
                            <td>
                              <Badge bg={statusVariant(day.status)}>
                                {statusLabel(day.status)}
                              </Badge>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.rawEvents)}
                              <span>
                                {formatInteger(day.rawOrders)} unique IDs
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.bronzeOrders)}
                            </td>
                            <td className={styles.numberCell}>
                              {day.missingOrders === 0 ? (
                                <span className={styles.matchValue}>0</span>
                              ) : (
                                <span className={styles.mismatchValue}>
                                  {formatInteger(day.missingOrders)}
                                </span>
                              )}
                            </td>
                            <td className={styles.numberCell}>
                              <span
                                className={
                                  day.subtotalDifferenceCents === 0
                                    ? styles.matchValue
                                    : styles.mismatchValue
                                }
                              >
                                {formatMoney(day.subtotalDifferenceCents)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <CountPair
                                expected={day.expectedItems}
                                actual={day.actualItems}
                              />
                            </td>
                            <td className={styles.numberCell}>
                              <CountPair
                                expected={day.expectedModifiers}
                                actual={day.actualModifiers}
                              />
                            </td>
                            <td className={styles.numberCell}>
                              <CountPair
                                expected={day.expectedPayments}
                                actual={day.actualPayments}
                              />
                            </td>
                            <td className={styles.numberCell}>
                              {day.unmappedOrders === 0 ? (
                                <span className={styles.matchValue}>
                                  Mapped
                                </span>
                              ) : (
                                <span className={styles.mismatchValue}>
                                  {formatInteger(day.unmappedOrders)} missing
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
                                    ? `Hide ${day.landingDate} details`
                                    : `Show ${day.landingDate} details`
                                }
                                aria-expanded={expanded}
                                onClick={() => toggleDate(day.landingDate)}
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
                              <td colSpan={11}>
                                <div className={styles.detailGrid}>
                                  <div>
                                    <span>Selected Raw subtotal</span>
                                    <strong>
                                      {formatMoney(day.rawSubtotalCents)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Bronze subtotal</span>
                                    <strong>
                                      {formatMoney(day.bronzeSubtotalCents)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Total delta</span>
                                    <strong>
                                      {formatMoney(day.totalDifferenceCents)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Repeated Raw events</span>
                                    <strong>
                                      {formatInteger(day.supersededEvents)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Lineage mismatches</span>
                                    <strong>
                                      {formatInteger(day.lineageMismatches)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Extra Bronze orders</span>
                                    <strong>
                                      {formatInteger(day.extraBronzeOrders)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Latest Raw arrival</span>
                                    <strong>
                                      {formatTimestamp(day.latestRawArrivalUtc)}
                                    </strong>
                                  </div>
                                  <div>
                                    <span>Bronze processed</span>
                                    <strong>
                                      {formatTimestamp(
                                        day.latestBronzeProcessedUtc,
                                      )}
                                    </strong>
                                  </div>
                                </div>
                                {day.missingOrderIds.length > 0 ? (
                                  <div className={styles.issueList}>
                                    <span>Missing order IDs</span>
                                    <div>
                                      {day.missingOrderIds.map((orderId) => (
                                        <code key={orderId}>{orderId}</code>
                                      ))}
                                    </div>
                                  </div>
                                ) : null}
                                {day.unmappedStoreVendorPairs.length > 0 ? (
                                  <div className={styles.issueList}>
                                    <span>Unmapped store/vendor IDs</span>
                                    <div>
                                      {day.unmappedStoreVendorPairs.map(
                                        (pair) => (
                                          <code key={pair}>{pair}</code>
                                        ),
                                      )}
                                    </div>
                                  </div>
                                ) : null}
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                    {visibleDays.length === 0 ? (
                      <tr>
                        <td colSpan={11} className={styles.noRows}>
                          No landing dates match this view.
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
    </Fragment>
  );
}
