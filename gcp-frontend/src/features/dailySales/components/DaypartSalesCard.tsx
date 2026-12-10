import React, { useEffect, useId, useRef, useState } from "react";
import { Card, Overlay, Table, Tooltip } from "react-bootstrap";
import type { DaypartCoverage, DaypartSalesDatum } from "../types";

interface DaypartSalesCardProps {
  data: DaypartSalesDatum[];
  coverage?: DaypartCoverage;
  loading?: boolean;
}

const formatCurrency = (value: number): string => {
  if (value >= 1000000) return `$${(value / 1000000).toFixed(2)}M`;
  if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
};

const formatNumber = (value: number): string => value.toLocaleString("en-US");

const formatPercent = (value: number): string => {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
};

const formatDate = (value: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(
    new Date(
      Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
    ),
  );
};

export default function DaypartSalesCard({
  data,
  coverage,
  loading = false,
}: DaypartSalesCardProps) {
  const coverageButtonRef = useRef<HTMLButtonElement | null>(null);
  const coverageHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const coverageTooltipId = useId();
  const [coverageOpen, setCoverageOpen] = useState(false);
  const maxSales = Math.max(...data.map((row) => row.sales), 0);
  const skeletonRows = Array.from(
    { length: Math.max(data.length, 4) },
    (_, index) => index,
  );
  const daypartSummary = data.length
    ? data.map((row) => row.daypart.toLowerCase()).join(", ")
    : "Sales by configured time of day";
  const excludedStores = coverage?.excludedStores ?? [];
  const coverageUnavailable = coverage === undefined;
  const showCoverageNotice =
    !loading &&
    (excludedStores.length > 0 || (coverageUnavailable && data.length > 0));

  const clearCoverageHideTimer = () => {
    if (coverageHideTimerRef.current) {
      clearTimeout(coverageHideTimerRef.current);
      coverageHideTimerRef.current = null;
    }
  };

  const showCoverage = () => {
    clearCoverageHideTimer();
    setCoverageOpen(true);
  };

  const scheduleCoverageHide = () => {
    clearCoverageHideTimer();
    coverageHideTimerRef.current = setTimeout(() => {
      setCoverageOpen(false);
    }, 180);
  };

  useEffect(
    () => () => {
      if (coverageHideTimerRef.current) {
        clearTimeout(coverageHideTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!showCoverageNotice) setCoverageOpen(false);
  }, [showCoverageNotice]);

  return (
    <Card className="custom-card daypart-sales-card">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <div>
          <Card.Title className="mb-0">Daypart Sales</Card.Title>
          <p className="text-muted fs-12 mb-0">{daypartSummary}</p>
        </div>
        <div className="d-flex align-items-center gap-2">
          {showCoverageNotice ? (
            <>
              <button
                ref={coverageButtonRef}
                type="button"
                className="daypart-sales-card__coverage-trigger"
                aria-label={
                  coverageUnavailable
                    ? "Daypart hourly coverage check unavailable"
                    : `${excludedStores.length} ${
                        excludedStores.length === 1
                          ? "store has"
                          : "stores have"
                      } sales days missing hourly detail`
                }
                aria-controls={coverageTooltipId}
                aria-describedby={coverageOpen ? coverageTooltipId : undefined}
                aria-expanded={coverageOpen}
                onBlur={scheduleCoverageHide}
                onClick={showCoverage}
                onFocus={showCoverage}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    clearCoverageHideTimer();
                    setCoverageOpen(false);
                    coverageButtonRef.current?.focus();
                  }
                }}
                onMouseEnter={showCoverage}
                onMouseLeave={scheduleCoverageHide}
              >
                <i className="ri-information-line" aria-hidden="true" />
              </button>
              <Overlay
                target={coverageButtonRef.current}
                show={coverageOpen}
                placement="left"
                flip
                rootClose
                onHide={() => setCoverageOpen(false)}
              >
                {(overlayProps) => (
                  <Tooltip
                    {...overlayProps}
                    id={coverageTooltipId}
                    className="daypart-coverage-tooltip"
                    onMouseEnter={showCoverage}
                    onMouseLeave={scheduleCoverageHide}
                  >
                    <div className="daypart-coverage-tooltip__title">
                      {coverageUnavailable
                        ? "Coverage check unavailable"
                        : "Missing hourly sales days"}
                    </div>
                    <div className="daypart-coverage-tooltip__summary">
                      {coverageUnavailable
                        ? "Daypart Sales loaded, but the API did not return its hourly coverage check. Totals may not represent every daily sale."
                        : "For the selected period, these stores have daily sales on one or more dates with no usable hourly rows. Those dates cannot contribute to Daypart Sales."}
                    </div>
                    {!coverageUnavailable ? (
                      <ul className="daypart-coverage-tooltip__stores">
                        {excludedStores.map((store) => (
                          <li key={store.storeId}>
                            <span className="daypart-coverage-tooltip__store-name">
                              {store.storeName} (#{store.storeId})
                            </span>
                            <span>
                              {store.missingCurrentDays} of {store.salesDays}
                              current sales
                              {store.salesDays === 1 ? " day" : " days"} missing
                              hourly rows
                            </span>
                            {store.firstMissingDate ? (
                              <span>
                                First missing:{" "}
                                {formatDate(store.firstMissingDate)}
                                {store.lastMissingDate &&
                                store.lastMissingDate !== store.firstMissingDate
                                  ? ` · Latest missing: ${formatDate(
                                      store.lastMissingDate,
                                    )}`
                                  : ""}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {!coverageUnavailable ? (
                      <div className="daypart-coverage-tooltip__scope">
                        This check covers the selected period. The Vs LY column
                        reflects the hourly rows available for its comparison
                        dates.
                      </div>
                    ) : null}
                  </Tooltip>
                )}
              </Overlay>
            </>
          ) : null}
          <span className="daypart-sales-card__status">
            {loading ? "Updating" : "Live"}
          </span>
        </div>
      </Card.Header>
      <Card.Body className="p-0">
        <div className="daypart-sales-card__body">
          {!loading && data.length === 0 ? (
            <div className="daypart-sales-card__empty">
              No daypart sales for this selection.
            </div>
          ) : (
            <div className="table-responsive">
              <Table className="table text-nowrap mb-0 daypart-sales-table">
                <thead>
                  <tr>
                    <th>Daypart</th>
                    <th>Window</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">Mix</th>
                    <th className="text-end">Checks</th>
                    <th className="text-end">Avg Check</th>
                    <th className="text-end">Vs LY</th>
                  </tr>
                </thead>
                <tbody>
                  {loading
                    ? skeletonRows.map((rowIndex) => (
                        <tr key={rowIndex}>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--name" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--window" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--value ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--mix ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                        </tr>
                      ))
                    : data.map((row) => {
                        const barWidth =
                          maxSales > 0
                            ? Math.max((row.sales / maxSales) * 100, 4)
                            : 0;
                        const isPositive =
                          row.salesChangePercent !== null &&
                          row.salesChangePercent >= 0;
                        return (
                          <tr key={row.daypart}>
                            <td>
                              <div className="daypart-sales-table__name">
                                {row.daypart}
                              </div>
                            </td>
                            <td className="text-muted">{row.window}</td>
                            <td className="text-end fw-semibold">
                              {formatCurrency(row.sales)}
                            </td>
                            <td className="text-end">
                              <div className="daypart-sales-table__mix">
                                <span>{row.salesMixPercent.toFixed(1)}%</span>
                                <div className="daypart-sales-table__bar">
                                  <div
                                    className="daypart-sales-table__bar-fill"
                                    style={{ width: `${barWidth}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="text-end">
                              {formatNumber(row.traffic)}
                            </td>
                            <td className="text-end">
                              {formatCurrency(row.avgCheck)}
                            </td>
                            <td
                              className={`text-end fw-medium ${
                                row.salesChangePercent === null
                                  ? "text-muted"
                                  : isPositive
                                    ? "text-success"
                                    : "text-danger"
                              }`}
                            >
                              {row.salesChangePercent === null
                                ? "—"
                                : formatPercent(row.salesChangePercent)}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </Table>
            </div>
          )}
        </div>
      </Card.Body>

      <style jsx>{`
        .daypart-sales-card__status {
          align-items: center;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 999px;
          color: #8ea2bd;
          display: inline-flex;
          font-size: 11px;
          font-weight: 600;
          line-height: 1;
          padding: 0.42rem 0.62rem;
          text-transform: uppercase;
        }

        .daypart-sales-card__coverage-trigger {
          align-items: center;
          background: transparent;
          border: 0;
          border-radius: 999px;
          color: #8ea2bd;
          display: inline-flex;
          font-size: 18px;
          height: 36px;
          justify-content: center;
          padding: 0;
          transition:
            color 120ms ease,
            background-color 120ms ease;
          width: 36px;
        }

        .daypart-sales-card__coverage-trigger:hover,
        .daypart-sales-card__coverage-trigger:focus-visible {
          background: rgba(255, 255, 255, 0.08);
          color: #f5f8fb;
          outline: none;
        }

        .daypart-sales-card__coverage-trigger:focus-visible {
          box-shadow: 0 0 0 3px rgba(90, 200, 250, 0.38);
        }

        .daypart-sales-card__body {
          min-height: 248px;
          position: relative;
        }

        .daypart-sales-card__empty {
          color: #8ea2bd;
          padding: 2rem 1.25rem;
          text-align: center;
        }

        .daypart-sales-table :global(th) {
          color: #8ea2bd;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0;
          text-transform: uppercase;
        }

        .daypart-sales-table :global(td),
        .daypart-sales-table :global(th) {
          padding: 0.78rem 1rem;
          vertical-align: middle;
        }

        .daypart-sales-table__name {
          color: #f5f8fb;
          font-weight: 700;
        }

        .daypart-sales-table__mix {
          align-items: center;
          display: inline-grid;
          gap: 0.5rem;
          grid-template-columns: 3.2rem 5.5rem;
          justify-content: end;
        }

        .daypart-sales-table__bar {
          background: rgba(255, 255, 255, 0.08);
          border-radius: 999px;
          height: 0.44rem;
          overflow: hidden;
        }

        .daypart-sales-table__bar-fill {
          background: linear-gradient(90deg, #5ac8fa, #00dc5a);
          border-radius: inherit;
          height: 100%;
        }

        .daypart-sales-skeleton {
          animation: daypartPulse 1.35s ease-in-out infinite;
          background: linear-gradient(
            90deg,
            rgba(255, 255, 255, 0.055),
            rgba(255, 255, 255, 0.11),
            rgba(255, 255, 255, 0.055)
          );
          background-size: 220% 100%;
          border-radius: 6px;
          height: 0.84rem;
        }

        .daypart-sales-skeleton--name {
          width: 5.5rem;
        }

        .daypart-sales-skeleton--window {
          width: 7.5rem;
        }

        .daypart-sales-skeleton--value {
          width: 4.7rem;
        }

        .daypart-sales-skeleton--mix {
          width: 8.5rem;
        }

        .daypart-sales-skeleton--short {
          width: 3.7rem;
        }

        @keyframes daypartPulse {
          0% {
            background-position: 120% 0;
          }
          100% {
            background-position: -120% 0;
          }
        }

        @media (max-width: 767.98px) {
          .daypart-sales-card__body {
            min-height: 312px;
          }

          .daypart-sales-table :global(td),
          .daypart-sales-table :global(th) {
            padding: 0.72rem 0.82rem;
          }
        }
      `}</style>
      <style jsx global>{`
        .daypart-coverage-tooltip {
          opacity: 1 !important;
          pointer-events: auto;
        }

        .daypart-coverage-tooltip .tooltip-inner {
          background: #0d1622;
          border: 1px solid #2b3a4d;
          box-shadow: 0 14px 36px rgba(0, 0, 0, 0.38);
          color: #eaf0f7;
          max-width: 390px;
          padding: 0.9rem 1rem;
          text-align: left;
        }

        .daypart-coverage-tooltip__title {
          color: #f8fafc;
          font-size: 13px;
          font-weight: 700;
          margin-bottom: 0.35rem;
        }

        .daypart-coverage-tooltip__summary {
          color: #b8c5d5;
          font-size: 12px;
          line-height: 1.45;
        }

        .daypart-coverage-tooltip__stores {
          display: grid;
          gap: 0.55rem;
          list-style: none;
          margin: 0.7rem 0 0;
          max-height: 240px;
          overflow-y: auto;
          padding: 0;
        }

        .daypart-coverage-tooltip__stores li {
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          color: #aebccd;
          display: grid;
          font-size: 11px;
          gap: 0.12rem;
          line-height: 1.35;
          padding-top: 0.5rem;
        }

        .daypart-coverage-tooltip__store-name {
          color: #f4f7fb;
          font-size: 12px;
          font-weight: 650;
        }

        .daypart-coverage-tooltip__scope {
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          color: #8294aa;
          font-size: 10px;
          line-height: 1.4;
          margin-top: 0.7rem;
          padding-top: 0.55rem;
        }
      `}</style>
    </Card>
  );
}
