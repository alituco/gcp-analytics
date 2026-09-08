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

export default function TimeHorizonGrid({ data }: TimeHorizonGridProps) {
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
                Sales $
              </th>
              <th className="text-muted fw-medium text-end time-horizon-grid-table__header">
                Traffic
              </th>
              <th className="text-muted fw-medium text-end time-horizon-grid-table__header">
                Variance vs LY
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => {
              const varianceToLY = row.varianceToLY;
              const hasLYComparison = varianceToLY !== null;
              const isLYPositive = varianceToLY !== null && varianceToLY >= 0;
              return (
                <tr key={row.horizon}>
                  <td className="fw-semibold text-nowrap time-horizon-grid-table__period">
                    {row.horizon}
                  </td>
                  <td className="text-end text-nowrap time-horizon-grid-table__sales">
                    {formatCurrency(row.sales)}
                  </td>
                  <td className="text-end text-nowrap time-horizon-grid-table__traffic">
                    {formatNumber(row.trafficCount)}
                  </td>
                  <td className="text-end">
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
                      <span className="text-muted time-horizon-grid-table__variance-label ms-1">
                        vs LY
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card.Body>
    </Card>
  );
}
