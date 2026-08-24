import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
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

import { getDunnItemCheckReconciliation } from "../api/dataValidationApi";
import type {
  DunnDataValidationStatus,
  DunnItemCheckReconciliationDay,
  DunnItemCheckReconciliationMetric,
  DunnItemCheckReconciliationResponse,
} from "../api/types";
import styles from "./DataValidationDashboard.module.css";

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
  if (status === "missing") return "Missing item coverage";
  return "No data";
}

function differencePct(
  metric: DunnItemCheckReconciliationMetric,
): number | null {
  if (metric.representedCheckNetSalesCents === 0) {
    return metric.adjustedItemSalesCents === 0 ? 0 : null;
  }
  return (
    (metric.differenceCents / Math.abs(metric.representedCheckNetSalesCents)) *
    100
  );
}

function absoluteDifferencePct(
  metric: DunnItemCheckReconciliationMetric,
): number | null {
  if (metric.absoluteDifferenceCents === 0) return 0;
  if (metric.representedCheckNetSalesCents === 0) return null;
  return (
    (metric.absoluteDifferenceCents /
      Math.abs(metric.representedCheckNetSalesCents)) *
    100
  );
}

function differenceVariant(
  metric: DunnItemCheckReconciliationMetric,
): "success" | "warning" | "danger" | "secondary" {
  const absolute = absoluteDifferencePct(metric);
  if (absolute === null) return "danger";
  if (absolute <= 0.1) return "success";
  if (absolute <= 1) return "warning";
  return "danger";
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

function StoreDetails({ day }: { day: DunnItemCheckReconciliationDay }) {
  const stores = useMemo(
    () =>
      [...day.stores].sort((left, right) => {
        const rank = (status: DunnDataValidationStatus) => {
          if (status === "missing") return 0;
          if (status === "review") return 1;
          if (status === "pending") return 2;
          return 3;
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
          <strong>Store-level item arithmetic</strong>
          <span>
            Difference compares adjusted items only with represented checks.
          </span>
        </div>
        <span>{formatInteger(stores.length)} stores</span>
      </div>
      <div className={styles.nestedTableWrap}>
        <Table
          size="sm"
          hover
          className={`mb-0 ${styles.itemReconciliationStoreTable} ${styles.centerMiddleColumns}`}
        >
          <thead>
            <tr>
              <th>Status</th>
              <th>Store</th>
              <th className="text-end">Check Coverage</th>
              <th className="text-end">Webhook Check Sales</th>
              <th className="text-end">Represented Check Sales</th>
              <th className="text-end">Adjusted Item Sales</th>
              <th className="text-end">Difference</th>
              <th className="text-end">Check QA</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((store) => (
              <tr
                key={store.storeId}
                className={
                  store.status === "review" ? styles.issueRow : undefined
                }
              >
                <td>
                  <Badge bg={statusVariant(store.status)}>
                    {statusLabel(store.status)}
                  </Badge>
                </td>
                <td className={styles.monthCell}>
                  Store #{String(store.storeId).padStart(3, "0")}
                </td>
                <td className={styles.numberCell}>
                  {formatPercent(store.coveragePct, 1)}
                  <span className={styles.subValue}>
                    {formatInteger(store.representedChecks)} /{" "}
                    {formatInteger(store.totalChecks)} checks
                  </span>
                  <span className={styles.subValue}>
                    {formatInteger(store.checksWithoutItems)} missing:{" "}
                    {formatInteger(store.nonzeroChecksWithoutItems)} nonzero;{" "}
                    {formatInteger(store.zeroSalesChecksWithoutItems)} zero-sale
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.checkNetSalesCents)}
                  <span className={styles.subValue}>
                    {formatInteger(store.nonzeroChecks)} nonzero-sales checks
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.representedCheckNetSalesCents)}
                  <span className={styles.subValue}>
                    {formatPercent(store.representedCheckSalesPct, 1)} of sales
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.adjustedItemSalesCents)}
                  <span className={styles.subValue}>
                    {formatMoney(store.itemAmountCents)} amount
                  </span>
                  <span className={styles.subValue}>
                    -{formatMoney(store.ticketDiscountCents)} ticket; -
                    {formatMoney(store.itemDiscountCents)} item discounts
                  </span>
                </td>
                <td className={styles.numberCell}>
                  <Badge
                    bg={differenceVariant(store)}
                    className={styles.readableMetricBadge}
                  >
                    {formatMoney(store.differenceCents)}
                  </Badge>
                  <span className={styles.subValue}>
                    {formatMoney(store.absoluteDifferenceCents)} absolute;{" "}
                    {formatPercent(store.accuracyPct, 3)} accuracy
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatInteger(store.exactChecks)} exact
                  <span className={styles.subValue}>
                    {formatInteger(store.withinOnePctChecks)} within 1%;{" "}
                    {formatInteger(store.invalidDiscountRows)} invalid discounts
                  </span>
                </td>
              </tr>
            ))}
            {stores.length === 0 ? (
              <tr>
                <td colSpan={8} className={styles.noRows}>
                  No store rows were returned for this business date.
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

export default function DunnItemCheckReconciliationPanel({
  active,
}: {
  active: boolean;
}) {
  const [report, setReport] =
    useState<DunnItemCheckReconciliationResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [showOverview, setShowOverview] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());
  const requested = useRef(false);

  const load = useCallback(async (refresh = false) => {
    try {
      refresh ? setRefreshing(true) : setLoading(true);
      setError(null);
      setReport(await getDunnItemCheckReconciliation(refresh));
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Failed to load Dunn item/check reconciliation.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!active || requested.current) return;
    requested.current = true;
    void load();
  }, [active, load]);

  const months = useMemo(
    () => [...(report?.months ?? [])].reverse(),
    [report?.months],
  );

  const toggleDate = (businessDate: string) => {
    setExpandedDates((current) => {
      const next = new Set(current);
      next.has(businessDate)
        ? next.delete(businessDate)
        : next.add(businessDate);
      return next;
    });
  };

  if (!active) return null;

  return (
    <section id="dunn-item-check-reconciliation" className="mt-4">
      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between gap-3 flex-wrap">
          <div>
            <div className="d-flex align-items-center gap-2 flex-wrap mb-1">
              <Card.Title className="mb-0">
                Webhook Item / Check Reconciliation
              </Card.Title>
              {report ? (
                <Badge bg={statusVariant(report.status)}>
                  {statusLabel(report.status)}
                </Badge>
              ) : null}
            </div>
            <span className="text-muted fs-12">
              {report?.statusDetail ??
                "Validating item amount minus discounts against represented webhook checks."}
            </span>
          </div>
          <div className="d-flex align-items-center gap-2 flex-wrap">
            {report ? (
              <Badge bg="light" text="dark">
                {formatDate(report.range.startDate)} -{" "}
                {formatDate(report.range.endDate)}
              </Badge>
            ) : null}
            <Button
              size="sm"
              variant={showOverview ? "secondary" : "outline-secondary"}
              aria-expanded={showOverview}
              aria-controls="dunn-item-reconciliation-overview"
              disabled={!report}
              onClick={() => setShowOverview((value) => !value)}
            >
              <i className="ri-bar-chart-box-line me-1" aria-hidden="true" />
              Overview
            </Button>
            <Button
              size="sm"
              variant={showSources ? "secondary" : "outline-secondary"}
              className="btn-icon"
              title="Item reconciliation sources and rules"
              aria-label="Item reconciliation sources and rules"
              aria-expanded={showSources}
              aria-controls="dunn-item-reconciliation-sources"
              disabled={!report}
              onClick={() => setShowSources((value) => !value)}
            >
              <i className="ri-information-line" aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              variant="outline-secondary"
              className="btn-icon"
              title="Refresh item/check reconciliation"
              aria-label="Refresh item/check reconciliation"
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
        </Card.Header>
      </Card>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {report && !report.freshness.isEvaluatedDateComplete ? (
        <Alert variant="warning" className={styles.preWebhookNote}>
          Webhook readiness for {formatDate(report.freshness.evaluatedDate)} is
          incomplete. This report stops at the latest complete date,{" "}
          {formatDate(report.freshness.latestCompleteDate)}.
        </Alert>
      ) : null}

      {loading && !report ? (
        <div className={styles.emptyState}>
          <Spinner animation="border" className="me-2" />
          Loading item/check reconciliation...
        </div>
      ) : report ? (
        <>
          <Collapse in={showSources}>
            <div
              id="dunn-item-reconciliation-sources"
              className={styles.sourceStrip}
            >
              <div className={styles.sourceItem}>
                Webhook checks
                <strong>{report.definitions.checks}</strong>
              </div>
              <div className={styles.sourceItem}>
                Items
                <strong>{report.definitions.items}</strong>
              </div>
              <div className={styles.sourceItem}>
                Arithmetic
                <strong>{report.definitions.arithmetic}</strong>
              </div>
              <div className={styles.sourceItem}>
                Status
                <strong>{report.definitions.status}</strong>
              </div>
              <div className={styles.sourceItem}>
                Coverage
                <strong>{report.definitions.coverage}</strong>
              </div>
              <div className={`${styles.sourceItem} ms-lg-auto`}>
                Timing
                <strong>{report.definitions.timing}</strong>
              </div>
            </div>
          </Collapse>

          <div className={styles.summaryGrid}>
            <SummaryCard
              label="All Webhook Check Sales"
              value={formatMoney(report.summary.checkNetSalesCents)}
              meta={`${formatInteger(report.summary.totalChecks)} eligible checks`}
            />
            <SummaryCard
              label="Represented Check Sales"
              value={formatMoney(report.summary.representedCheckNetSalesCents)}
              meta={`${formatPercent(
                report.summary.representedCheckSalesPct,
                2,
              )} of webhook check sales`}
            />
            <SummaryCard
              label="Adjusted Item Sales"
              value={formatMoney(report.summary.adjustedItemSalesCents)}
              meta={`${formatMoney(
                report.summary.itemAmountCents,
              )} amount - ${formatMoney(
                report.summary.ticketDiscountCents,
              )} ticket - ${formatMoney(
                report.summary.itemDiscountCents,
              )} item discounts`}
            />
            <SummaryCard
              label="Represented-Check Difference"
              value={formatMoney(report.summary.differenceCents)}
              meta={`${formatMoney(
                report.summary.absoluteDifferenceCents,
              )} absolute mismatch; ${formatPercent(
                report.summary.accuracyPct,
                3,
              )} accuracy; ${formatPercent(
                report.summary.nonzeroCoveragePct,
                1,
              )} nonzero-sales check coverage`}
            />
          </div>

          <Card className="custom-card">
            <Card.Header>
              <Card.Title className="mb-1">Latest Business Days</Card.Title>
              <span className="text-muted fs-12">
                Dollar difference uses represented checks; coverage identifies
                checks with no item rows.
              </span>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.recentTableWrap}>
                <Table
                  hover
                  className={`mb-0 ${styles.itemReconciliationTable} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th aria-label="Expand store details" />
                      <th>Business Date</th>
                      <th className="text-end">Webhook Checks</th>
                      <th className="text-end">Check Coverage</th>
                      <th className="text-end">Represented Check Sales</th>
                      <th className="text-end">Adjusted Item Sales</th>
                      <th className="text-end">Difference</th>
                      <th className="text-end">Accuracy</th>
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
                                    ? "Hide store reconciliation"
                                    : "Show store reconciliation"
                                }
                                aria-label={
                                  expanded
                                    ? "Hide store reconciliation"
                                    : "Show store reconciliation"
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
                              {formatMoney(day.checkNetSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(day.totalChecks)} checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(day.coveragePct, 1)}
                              <span className={styles.subValue}>
                                {formatInteger(day.representedChecks)} /{" "}
                                {formatInteger(day.totalChecks)} checks
                              </span>
                              <span className={styles.subValue}>
                                {formatInteger(day.checksWithoutItems)} missing:{" "}
                                {formatInteger(day.nonzeroChecksWithoutItems)}
                                nonzero;{" "}
                                {formatInteger(day.zeroSalesChecksWithoutItems)}
                                zero-sale
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.representedCheckNetSalesCents)}
                              <span className={styles.subValue}>
                                {formatPercent(day.representedCheckSalesPct, 1)}
                                of sales
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.adjustedItemSalesCents)}
                              <span className={styles.subValue}>
                                {formatMoney(day.itemAmountCents)} amount
                              </span>
                              <span className={styles.subValue}>
                                -{formatMoney(day.ticketDiscountCents)} ticket;
                                -{formatMoney(day.itemDiscountCents)} item
                                discounts
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(day)}
                                className={styles.readableMetricBadge}
                              >
                                {formatMoney(day.differenceCents)}
                              </Badge>
                              <span className={styles.subValue}>
                                {formatPercent(differencePct(day), 3)};{" "}
                                {formatMoney(day.absoluteDifferenceCents)}{" "}
                                absolute
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(day.accuracyPct, 3)}
                              <span className={styles.subValue}>
                                {formatPercent(day.withinOnePctCheckPct, 1)} of
                                represented checks within 1%
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.exactChecks)} exact
                              <span className={styles.subValue}>
                                {formatInteger(day.invalidDiscountRows)} invalid
                                discounts
                              </span>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className={styles.expandedDetailRow}>
                              <td colSpan={9}>
                                <StoreDetails day={day} />
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                    {report.days.length === 0 ? (
                      <tr>
                        <td colSpan={9} className={styles.noRows}>
                          No webhook item/check days were found.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>

          <Collapse in={showOverview}>
            <div
              id="dunn-item-reconciliation-overview"
              className={styles.overviewSection}
            >
              <Card className="custom-card mb-0">
                <Card.Header>
                  <Card.Title className="mb-1">
                    Monthly Item / Check Reconciliation
                  </Card.Title>
                  <span className="text-muted fs-12">
                    {formatMonth(report.range.startDate.slice(0, 7))} through{" "}
                    {report.range.endDate
                      ? formatMonth(report.range.endDate.slice(0, 7))
                      : "the latest complete webhook date"}
                  </span>
                </Card.Header>
                <Card.Body className="p-0">
                  <div className={styles.tableWrap}>
                    <Table
                      hover
                      className={`mb-0 ${styles.itemReconciliationMonthlyTable} ${styles.centerMiddleColumns}`}
                    >
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="text-end">Webhook Check Sales</th>
                          <th className="text-end">Represented Check Sales</th>
                          <th className="text-end">Adjusted Item Sales</th>
                          <th className="text-end">Difference</th>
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
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.checkNetSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(month.totalChecks)} checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.representedCheckNetSalesCents)}
                              <span className={styles.subValue}>
                                {formatPercent(
                                  month.representedCheckSalesPct,
                                  1,
                                )}{" "}
                                of sales
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.adjustedItemSalesCents)}
                              <span className={styles.subValue}>
                                {formatMoney(month.itemAmountCents)} amount
                              </span>
                              <span className={styles.subValue}>
                                -{formatMoney(month.ticketDiscountCents)}{" "}
                                ticket; -{formatMoney(month.itemDiscountCents)}{" "}
                                item discounts
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(month)}
                                className={styles.readableMetricBadge}
                              >
                                {formatMoney(month.differenceCents)}
                              </Badge>
                              <span className={styles.subValue}>
                                {formatPercent(differencePct(month), 3)};{" "}
                                {formatMoney(month.absoluteDifferenceCents)}
                                absolute
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(month.accuracyPct, 3)}
                              <span className={styles.subValue}>
                                {formatPercent(month.withinOnePctCheckPct, 1)}{" "}
                                within 1%
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatPercent(month.nonzeroCoveragePct, 1)}
                              <span className={styles.subValue}>
                                {formatInteger(month.representedNonzeroChecks)}{" "}
                                / {formatInteger(month.nonzeroChecks)}{" "}
                                nonzero-sales checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(month.nonzeroChecksWithoutItems)}
                              nonzero-sales missing
                              <span className={styles.subValue}>
                                {formatInteger(
                                  month.zeroSalesChecksWithoutItems,
                                )}{" "}
                                zero-sale missing;{" "}
                                {formatInteger(month.invalidDiscountRows)}{" "}
                                invalid discounts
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
    </section>
  );
}
