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

import Seo from "@/shared/layouts-components/seo/seo";

import { getDunnDataValidation } from "../api/dataValidationApi";
import type {
  DunnDataValidationDay,
  DunnDataValidationMetric,
  DunnDataValidationResponse,
  DunnDataValidationStatus,
} from "../api/types";
import DataValidationBrandSwitch from "./DataValidationBrandSwitch";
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

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function statusVariant(
  status: DunnDataValidationStatus,
): "success" | "warning" | "danger" | "info" | "secondary" {
  if (status === "healthy") return "success";
  if (status === "pending") return "warning";
  if (status === "review") return "danger";
  if (status === "pre_webhook") return "info";
  return "secondary";
}

function statusLabel(status: DunnDataValidationStatus): string {
  if (status === "healthy") return "Healthy";
  if (status === "pending") return "Pending";
  if (status === "review") return "Review required";
  if (status === "pre_webhook") return "Pre-webhook";
  return "No data";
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
        const leftIssue = left.status === "review" ? 0 : 1;
        const rightIssue = right.status === "review" ? 0 : 1;
        return (
          leftIssue - rightIssue || Number(left.storeId) - Number(right.storeId)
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
            {formatInteger(day.missingWebhookStoreDays)} missing webhook
            store-days
            {day.webhookOnlyStoreDays > 0
              ? `; ${formatInteger(day.webhookOnlyStoreDays)} webhook-only`
              : ""}
          </span>
        </div>
        <span>{formatInteger(stores.length)} stores represented</span>
      </div>
      <div className={styles.nestedTableWrap}>
        <Table size="sm" hover className={`mb-0 ${styles.nestedTable}`}>
          <thead>
            <tr>
              <th>Status</th>
              <th>Store</th>
              <th className="text-end">Direct Scrape</th>
              <th className="text-end">Webhook Adjusted</th>
              <th className="text-end">Sales Difference</th>
              <th className="text-end">Transaction Difference</th>
              <th className="text-end">Non-closed</th>
              <th>Webhook Source</th>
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
                  {store.storeName}
                  <span className={styles.subValue}>
                    #{storeNumber(store.storeId)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {store.scrapedNoData
                    ? "No data"
                    : formatMoney(store.scrapedSalesCents)}
                  <span className={styles.subValue}>
                    {formatInteger(store.scrapedTransactions)} tx
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.webhookSalesCents)}
                  <span className={styles.subValue}>
                    Raw {formatMoney(store.rawWebhookSalesCents)}; gift cards -
                    {formatMoney(store.excludedGiftCardCents)}
                  </span>
                  <span className={styles.subValue}>
                    {formatInteger(store.webhookChecks)} closed checks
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
                  {formatInteger(store.nonClosedChecks)}
                  <span className={styles.subValue}>
                    {formatMoney(store.nonClosedSalesCents)}
                  </span>
                </td>
                <td>
                  {store.sourceSystems.join(", ") || "-"}
                  <span className={styles.subValue}>
                    {formatTimestamp(store.latestWebhookIngestedAtUtc)}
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
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  useEffect(() => {
    void load();
  }, [load]);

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

  return (
    <Fragment>
      <Seo title="Dunn Brothers Data Validation" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <div className="d-flex align-items-center gap-2 mb-1">
            <h1 className="page-title fw-semibold fs-20 mb-0">
              Dunn Brothers Data Validation
            </h1>
            {report ? (
              <Badge bg={statusVariant(report.status)}>
                {statusLabel(report.status)}
              </Badge>
            ) : null}
          </div>
          <div className="text-muted fs-13">
            Direct Plum dashboard scrape vs AnyConnector webhook checks
          </div>
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <DataValidationBrandSwitch activeBrand="dunn_brothers" />
          <Button
            variant={showOverview ? "secondary" : "outline-secondary"}
            aria-expanded={showOverview}
            aria-controls="dunn-validation-overview"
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

      {report?.summary.preWebhookStoreDays ? (
        <Alert variant="info" className={styles.preWebhookNote}>
          January 1-18 predates the Dunn webhook feed. The page keeps those
          scrape rows visible as history but excludes them from accuracy:{" "}
          {formatInteger(report.summary.preWebhookStoreDays)} store-days,{" "}
          {formatMoney(report.summary.preWebhookSalesCents)}.
        </Alert>
      ) : null}

      <Collapse in={showSources}>
        <div id="dunn-validation-sources" className={styles.sourceStrip}>
          <div className={styles.sourceItem}>
            Direct scrape
            <strong>{report?.definitions.reference ?? "-"}</strong>
          </div>
          <div className={styles.sourceItem}>
            Webhook checks
            <strong>{report?.definitions.webhook ?? "-"}</strong>
          </div>
          <div className={styles.sourceItem}>
            Comparison
            <strong>{report?.definitions.comparison ?? "-"}</strong>
          </div>
          <div className={styles.sourceItem}>
            Gift-card adjustment
            <strong>{report?.definitions.giftCardExclusion ?? "-"}</strong>
          </div>
          <div className={styles.sourceItem}>
            Timing
            <strong>{report?.definitions.timing ?? "-"}</strong>
          </div>
          <div className={`${styles.sourceItem} ms-lg-auto`}>
            Latest webhook arrival
            <strong>
              {formatTimestamp(
                report?.freshness.latestWebhookIngestedAtUtc ?? null,
              )}
            </strong>
          </div>
        </div>
      </Collapse>

      {loading && !report ? (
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
                  Select a row to inspect every store represented by either
                  source
                </span>
              </div>
              <Badge bg="light" text="dark">
                Through {formatDate(report.range.endDate)}
              </Badge>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.recentTableWrap}>
                <Table hover className={`mb-0 ${styles.dunnRecentTable}`}>
                  <thead>
                    <tr>
                      <th aria-label="Expand store details" />
                      <th>Business Date</th>
                      <th className="text-end">Direct Scrape</th>
                      <th className="text-end">Webhook Adjusted</th>
                      <th className="text-end">Sales Difference</th>
                      <th className="text-end">Transaction Difference</th>
                      <th className="text-end">Coverage</th>
                      <th className="text-end">Non-closed</th>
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
                              {formatMoney(day.scrapedSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(day.scrapedTransactions)} tx
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(day.webhookSalesCents)}
                              <span className={styles.subValue}>
                                Raw {formatMoney(day.rawWebhookSalesCents)};
                                gift cards -
                                {formatMoney(day.excludedGiftCardCents)}
                              </span>
                              <span className={styles.subValue}>
                                {formatInteger(day.webhookChecks)} closed checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(day.salesDifferencePct)}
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
                                {formatInteger(day.scrapedPositiveStoreDays)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(day.nonClosedChecks)}
                              <span className={styles.subValue}>
                                {formatMoney(day.nonClosedSalesCents)}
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
                  label="Direct Scrape Sales"
                  value={formatMoney(report.summary.scrapedSalesCents)}
                  meta={`Compared from ${formatDate(
                    report.range.comparisonStartDate,
                  )}`}
                />
                <SummaryCard
                  label="Webhook Adjusted Sales"
                  value={formatMoney(report.summary.webhookSalesCents)}
                  meta={`Raw ${formatMoney(
                    report.summary.rawWebhookSalesCents,
                  )}; gift cards -${formatMoney(
                    report.summary.excludedGiftCardCents,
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
                <SummaryCard
                  label="Store-day Coverage"
                  value={formatPercent(report.summary.coveragePct, 1)}
                  meta={`${formatInteger(
                    report.summary.missingWebhookStoreDays,
                  )} missing; ${formatInteger(
                    report.summary.webhookOnlyStoreDays,
                  )} webhook-only`}
                />
              </div>

              <Card className="custom-card mb-0">
                <Card.Header>
                  <Card.Title className="mb-1">
                    Monthly Dunn Validation
                  </Card.Title>
                  <span className="text-muted fs-12">
                    January 2026 through {formatMonth(months[0]?.month ?? "")}
                  </span>
                </Card.Header>
                <Card.Body className="p-0">
                  <div className={styles.tableWrap}>
                    <Table hover className={`mb-0 ${styles.dunnMonthlyTable}`}>
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="text-end">Direct Scrape</th>
                          <th className="text-end">Webhook Adjusted</th>
                          <th className="text-end">Sales Difference</th>
                          <th className="text-end">Transaction Difference</th>
                          <th className="text-end">Accuracy</th>
                          <th className="text-end">Coverage</th>
                          <th className="text-end">Missing</th>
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
                                {month.preWebhookStoreDays > 0
                                  ? `; ${formatInteger(
                                      month.preWebhookStoreDays,
                                    )} pre-webhook`
                                  : ""}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.scrapedSalesCents)}
                              <span className={styles.subValue}>
                                {formatInteger(month.scrapedTransactions)} tx
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatMoney(month.webhookSalesCents)}
                              <span className={styles.subValue}>
                                Raw {formatMoney(month.rawWebhookSalesCents)};
                                gift cards -
                                {formatMoney(month.excludedGiftCardCents)}
                              </span>
                              <span className={styles.subValue}>
                                {formatInteger(month.webhookChecks)} closed
                                checks
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              <Badge
                                bg={differenceVariant(month.salesDifferencePct)}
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
                                {formatInteger(month.scrapedPositiveStoreDays)}
                              </span>
                            </td>
                            <td className={styles.numberCell}>
                              {formatInteger(month.missingWebhookStoreDays)}
                              <span className={styles.subValue}>
                                {formatInteger(month.webhookOnlyStoreDays)}{" "}
                                webhook-only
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
