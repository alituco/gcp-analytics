import React, { Fragment, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  Spinner,
  Table,
} from "react-bootstrap";

import type {
  DunnDataValidationStatus,
  DunnItemReconciliationDay,
  DunnItemReconciliationResponse,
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
  if (status === "missing") return "Missing items";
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

function adjustmentText(input: {
  ticketDiscountCents: number;
  itemDiscountCents: number;
  voidCents: number;
  compCents: number;
}): string {
  return [
    `${formatMoney(input.ticketDiscountCents)} ticket`,
    `${formatMoney(input.itemDiscountCents)} item`,
    `${formatMoney(input.voidCents)} voids`,
    `${formatMoney(input.compCents)} comps`,
  ].join("; ");
}

function ItemStoreDetails({ day }: { day: DunnItemReconciliationDay }) {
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
          <strong>Store item reconciliation</strong>
          <span>
            {formatInteger(day.missingPositiveItemChecks)} sales-bearing checks
            missing items; {formatInteger(day.itemOnlyChecks)} item-only checks
          </span>
        </div>
        <span>{formatInteger(stores.length)} stores</span>
      </div>
      <div className={styles.nestedTableWrap}>
        <Table
          size="sm"
          hover
          className={`mb-0 ${styles.itemNestedTable} ${styles.centerMiddleColumns}`}
        >
          <thead>
            <tr>
              <th>Status</th>
              <th>Store</th>
              <th className="text-end">Webhook Checks</th>
              <th className="text-end">Adjusted Items</th>
              <th className="text-end">Adjustments</th>
              <th className="text-end">Matched Difference</th>
              <th className="text-end">Coverage</th>
              <th className="text-end">QA</th>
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
                  {formatMoney(store.checkSalesCents)}
                  <span className={styles.subValue}>
                    {formatInteger(store.webhookChecks)} closed checks
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatMoney(store.adjustedItemSalesCents)}
                  <span className={styles.subValue}>
                    Gross {formatMoney(store.grossItemSalesCents)}
                  </span>
                  <span className={styles.subValue}>
                    {formatInteger(store.itemLines)} item lines
                  </span>
                </td>
                <td className={styles.numberCell}>
                  -{formatMoney(store.totalAdjustmentCents)}
                  <span className={styles.subValue}>
                    {adjustmentText(store)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  <Badge
                    bg={differenceVariant(store.matchedSalesDifferencePct)}
                    className={styles.readableMetricBadge}
                  >
                    {formatMoney(store.matchedSalesDifferenceCents)}
                  </Badge>
                  <span className={styles.subValue}>
                    {formatPercent(store.matchedSalesDifferencePct, 3)}
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatPercent(store.coveragePct, 1)}
                  <span className={styles.subValue}>
                    {formatInteger(store.coveredPositiveChecks)} /{" "}
                    {formatInteger(store.positiveWebhookChecks)} sales-bearing
                  </span>
                </td>
                <td className={styles.numberCell}>
                  {formatPercent(store.withinOnePctMatchedCheckPct, 1)} within
                  1%
                  <span className={styles.subValue}>
                    {formatInteger(store.missingPositiveItemChecks)} positive
                    missing; {formatInteger(store.itemOnlyChecks)} item-only
                  </span>
                  <span className={styles.subValue}>
                    {formatInteger(store.missingItemChecks)} total checks
                    without items
                  </span>
                </td>
              </tr>
            ))}
            {stores.length === 0 ? (
              <tr>
                <td colSpan={8} className={styles.noRows}>
                  No Dunn check or item rows were found for this business date.
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

export default function DunnItemReconciliationPanel({
  report,
  loading,
  error,
  showOverview,
}: {
  report: DunnItemReconciliationResponse | null;
  loading: boolean;
  error: string | null;
  showOverview: boolean;
}) {
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());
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

  if (error) return <Alert variant="danger">{error}</Alert>;
  if (loading && !report) {
    return (
      <div className={styles.emptyState}>
        <Spinner animation="border" className="me-2" />
        Loading Dunn item reconciliation...
      </div>
    );
  }
  if (!report) return null;

  return (
    <>
      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between gap-2">
          <div>
            <Card.Title className="mb-1">Latest Business Days</Card.Title>
            <span className="text-muted fs-12">
              Webhook check net sales and adjusted item totals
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
              className={`mb-0 ${styles.itemRecentTable} ${styles.centerMiddleColumns}`}
            >
              <thead>
                <tr>
                  <th aria-label="Expand store details" />
                  <th>Business Date</th>
                  <th className="text-end">Webhook Checks</th>
                  <th className="text-end">Adjusted Items</th>
                  <th className="text-end">Matched Difference</th>
                  <th className="text-end">Coverage</th>
                  <th className="text-end">Check Match</th>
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
                          {formatMoney(day.checkSalesCents)}
                          <span className={styles.subValue}>
                            {formatInteger(day.webhookChecks)} closed checks
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatMoney(day.adjustedItemSalesCents)}
                          <span className={styles.subValue}>
                            Gross {formatMoney(day.grossItemSalesCents)} -{" "}
                            {formatMoney(day.totalAdjustmentCents)} adjustments
                          </span>
                          <span className={styles.subValue}>
                            {formatInteger(day.itemLines)} item lines
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          <Badge
                            bg={differenceVariant(
                              day.matchedSalesDifferencePct,
                            )}
                            className={styles.readableMetricBadge}
                          >
                            {formatMoney(day.matchedSalesDifferenceCents)}
                          </Badge>
                          <span className={styles.subValue}>
                            {formatPercent(day.matchedSalesDifferencePct, 3)}
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatPercent(day.coveragePct, 1)}
                          <span className={styles.subValue}>
                            {formatInteger(day.coveredPositiveChecks)} /{" "}
                            {formatInteger(day.positiveWebhookChecks)}
                            sales-bearing
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatPercent(day.withinOnePctMatchedCheckPct, 1)}
                          <span className={styles.subValue}>
                            {formatInteger(day.withinOnePctMatchedChecks)} /{" "}
                            {formatInteger(day.matchedChecks)} within 1%
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatInteger(day.missingPositiveItemChecks)}{" "}
                          positive missing
                          <span className={styles.subValue}>
                            {formatInteger(day.missingItemChecks)} total
                            missing; {formatInteger(day.itemOnlyChecks)}{" "}
                            item-only
                          </span>
                        </td>
                      </tr>
                      {expanded ? (
                        <tr className={styles.expandedDetailRow}>
                          <td colSpan={8}>
                            <ItemStoreDetails day={day} />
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
          id="dunn-item-validation-overview"
          className={styles.overviewSection}
        >
          <div className={styles.summaryGrid}>
            <SummaryCard
              label="Webhook Check Sales"
              value={formatMoney(report.summary.checkSalesCents)}
              meta={`${formatInteger(report.summary.webhookChecks)} closed checks from ${formatDate(report.range.webhookFirstDate)}`}
            />
            <SummaryCard
              label="Adjusted Item Sales"
              value={formatMoney(report.summary.adjustedItemSalesCents)}
              meta={`Gross ${formatMoney(report.summary.grossItemSalesCents)} - ${formatMoney(report.summary.totalAdjustmentCents)} adjustments`}
            />
            <SummaryCard
              label="Matched Difference"
              value={formatMoney(report.summary.matchedSalesDifferenceCents)}
              meta={`${formatPercent(report.summary.matchedSalesDifferencePct, 3)}; ${formatPercent(report.summary.salesAccuracyPct, 3)} accuracy`}
            />
            <SummaryCard
              label="Sales-Bearing Coverage"
              value={formatPercent(report.summary.coveragePct, 2)}
              meta={`${formatInteger(report.summary.coveredPositiveChecks)} / ${formatInteger(report.summary.positiveWebhookChecks)} checks`}
            />
          </div>

          <Card className="custom-card mb-0">
            <Card.Header>
              <Card.Title className="mb-1">
                Monthly Item Reconciliation
              </Card.Title>
              <span className="text-muted fs-12">
                Available {formatDate(report.range.webhookFirstDate)} through{" "}
                {formatDate(report.range.webhookLastDate)}
              </span>
            </Card.Header>
            <Card.Body className="p-0">
              <div className={styles.tableWrap}>
                <Table
                  hover
                  className={`mb-0 ${styles.itemMonthlyTable} ${styles.centerMiddleColumns}`}
                >
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th className="text-end">Webhook Checks</th>
                      <th className="text-end">Adjusted Items</th>
                      <th className="text-end">Matched Difference</th>
                      <th className="text-end">Accuracy</th>
                      <th className="text-end">Coverage</th>
                      <th className="text-end">Check Match</th>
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
                          {formatMoney(month.checkSalesCents)}
                          <span className={styles.subValue}>
                            {formatInteger(month.webhookChecks)} closed checks
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatMoney(month.adjustedItemSalesCents)}
                          <span className={styles.subValue}>
                            Gross {formatMoney(month.grossItemSalesCents)} -{" "}
                            {formatMoney(month.totalAdjustmentCents)}
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          <Badge
                            bg={differenceVariant(
                              month.matchedSalesDifferencePct,
                            )}
                            className={styles.readableMetricBadge}
                          >
                            {formatMoney(month.matchedSalesDifferenceCents)}
                          </Badge>
                          <span className={styles.subValue}>
                            {formatPercent(month.matchedSalesDifferencePct, 3)}
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatPercent(month.salesAccuracyPct, 3)}
                          <span className={styles.subValue}>
                            {formatInteger(month.exactMatchedChecks)} exact
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatPercent(month.coveragePct, 1)}
                          <span className={styles.subValue}>
                            {formatInteger(month.coveredPositiveChecks)} /{" "}
                            {formatInteger(month.positiveWebhookChecks)}
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatPercent(month.withinOnePctMatchedCheckPct, 1)}
                          <span className={styles.subValue}>
                            {formatInteger(month.withinOnePctMatchedChecks)} /{" "}
                            {formatInteger(month.matchedChecks)}
                          </span>
                        </td>
                        <td className={styles.numberCell}>
                          {formatInteger(month.missingPositiveItemChecks)}
                          positive missing
                          <span className={styles.subValue}>
                            {formatInteger(month.missingItemChecks)} total
                            missing; {formatInteger(month.itemOnlyChecks)}
                            item-only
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
  );
}
