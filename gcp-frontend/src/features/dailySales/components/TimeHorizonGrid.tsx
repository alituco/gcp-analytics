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
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">Time Horizon Comparison</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table className="table mb-0 text-nowrap" responsive>
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium">Period</th>
              <th className="text-muted fw-medium text-end">Sales $</th>
              <th className="text-muted fw-medium text-end">Traffic</th>
              <th className="text-muted fw-medium text-end">Variance</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => {
              const isLYPositive = row.varianceToLY >= 0;
              const isIndustryPositive = row.varianceToIndustry >= 0;
              return (
                <tr key={row.horizon}>
                  <td className="fw-semibold">{row.horizon}</td>
                  <td className="text-end">{formatCurrency(row.sales)}</td>
                  <td className="text-end">{formatNumber(row.trafficCount)}</td>
                  <td className="text-end">
                    <div className="d-flex flex-column align-items-end">
                      <div
                        className={`d-flex align-items-center ${isLYPositive ? "text-success" : "text-danger"}`}
                      >
                        <i
                          className={`ri-arrow-${isLYPositive ? "up" : "down"}-line fs-12 me-1`}
                        ></i>
                        <span className="fw-medium fs-12">
                          {isLYPositive ? "+" : ""}
                          {row.varianceToLY.toFixed(1)}%
                        </span>
                        <span className="text-muted fs-10 ms-1">LY</span>
                      </div>
                      <div
                        className={`d-flex align-items-center mt-1 ${isIndustryPositive ? "text-success" : "text-danger"}`}
                      >
                        <i
                          className={`ri-arrow-${isIndustryPositive ? "up" : "down"}-line fs-12 me-1`}
                        ></i>
                        <span className="fw-medium fs-12">
                          {isIndustryPositive ? "+" : ""}
                          {row.varianceToIndustry.toFixed(1)}%
                        </span>
                        <span className="text-muted fs-10 ms-1">Ind</span>
                      </div>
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
