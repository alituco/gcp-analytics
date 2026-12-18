import React from "react";
import { Card, Table } from "react-bootstrap";
import type { TimeHorizonData } from "../types";

interface TimeHorizonGridProps {
  data: TimeHorizonData[];
}

const formatCurrency = (value: number): string => {
  if (value >= 1000000) {
    return `$${(value / 1000000).toFixed(2)}M`;
  }
  if (value >= 1000) {
    return `$${(value / 1000).toFixed(0)}K`;
  }
  return `$${value.toFixed(0)}`;
};

const formatNumber = (value: number): string => {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}K`;
  }
  return value.toLocaleString();
};

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function comparisonNote({ coverage, varianceToLY }: TimeHorizonData) {
  if (!coverage) return "";
  const {
    matchedDays,
    eligibleDays,
    excludedDays,
    comparisonStart,
    storeCount,
  } = coverage;
  if (!eligibleDays) return "No eligible days";

  const notes: string[] = [];
  if (excludedDays && storeCount === 1 && comparisonStart) {
    notes.push(`Since ${shortDate.format(new Date(comparisonStart))}`);
  } else if (excludedDays) {
    notes.push(`${excludedDays} excluded`);
  }
  if (matchedDays < eligibleDays || excludedDays) {
    const unit = storeCount === 1 ? "day" : "store-day";
    notes.push(
      `${matchedDays}/${eligibleDays} ${unit}${eligibleDays === 1 ? "" : "s"}`,
    );
  }
  if (matchedDays < eligibleDays)
    notes.push(`${eligibleDays - matchedDays} missing`);
  if (matchedDays && varianceToLY === null)
    notes.push("Matched sales last year were $0");
  return notes.join(" · ");
}

export default function TimeHorizonGrid({ data }: TimeHorizonGridProps) {
  const hasPartialPeriod = data.some(
    ({ coverage }) =>
      coverage &&
      (coverage.excludedDays > 0 ||
        coverage.matchedDays < coverage.eligibleDays),
  );
  return (
    <Card className="custom-card time-horizon-grid-card">
      <Card.Header>
        <Card.Title className="mb-0">Time Horizon Comparison</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table
          className="table table-sm mb-0 time-horizon-grid-table"
          responsive
        >
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium time-horizon-grid-table__header">
                Period
              </th>
              <th className="text-muted fw-medium text-end time-horizon-grid-table__header">
                Sales
              </th>
              <th className="text-muted fw-medium text-end time-horizon-grid-table__header">
                Traffic
              </th>
              <th className="text-muted fw-medium text-end time-horizon-grid-table__header">
                vs LY
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => {
              const varianceToLY = row.varianceToLY;
              const note = comparisonNote(row);
              const cell = note ? "border-bottom-0 pb-0" : "";
              const hasLYComparison = varianceToLY !== null;
              const isLYPositive = varianceToLY !== null && varianceToLY >= 0;
              return (
                <React.Fragment key={row.horizon}>
                  <tr>
                    <td
                      className={`fw-semibold text-nowrap time-horizon-grid-table__period ${cell}`}
                    >
                      {row.horizon}
                    </td>
                    <td
                      className={`text-end text-nowrap time-horizon-grid-table__sales ${cell}`}
                    >
                      {formatCurrency(row.sales)}
                    </td>
                    <td
                      className={`text-end text-nowrap time-horizon-grid-table__traffic ${cell}`}
                    >
                      {formatNumber(row.trafficCount)}
                    </td>
                    <td className={`text-end ${cell}`}>
                      <div
                        className={`d-flex align-items-center justify-content-end text-nowrap ${hasLYComparison ? (isLYPositive ? "text-success" : "text-danger") : "text-muted"}`}
                      >
                        {hasLYComparison && (
                          <i
                            className={`ri-arrow-${isLYPositive ? "up" : "down"}-line time-horizon-grid-table__variance-icon me-1`}
                          ></i>
                        )}
                        <span className="fw-medium time-horizon-grid-table__variance-value">
                          {varianceToLY !== null
                            ? `${isLYPositive ? "+" : ""}${varianceToLY.toFixed(1)}%`
                            : "N/A"}
                        </span>
                      </div>
                    </td>
                  </tr>
                  {note && (
                    <tr>
                      <td
                        colSpan={4}
                        className="text-muted text-end text-wrap lh-sm pt-0"
                      >
                        <span className="visually-hidden">
                          {row.horizon} comparison coverage{" "}
                        </span>
                        <span className="fs-11">{note}</span>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
        {hasPartialPeriod && (
          <p className="text-muted fs-11 m-0 p-2">
            Sales and traffic include all reported days. Variance uses only
            matched days at the same store, 52 weeks apart.
          </p>
        )}
      </Card.Body>
    </Card>
  );
}
