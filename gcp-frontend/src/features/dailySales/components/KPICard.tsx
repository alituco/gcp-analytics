import React from "react";
import { Card } from "react-bootstrap";
import type { KPIMetric } from "../types";

interface KPICardProps {
  metric: KPIMetric;
}

const formatValue = (value: number, format: KPIMetric["format"]): string => {
  switch (format) {
    case "currency":
      return value >= 1000
        ? `$${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K`
        : `$${value.toFixed(2)}`;
    case "percent":
      return `${value.toFixed(1)}%`;
    case "number":
      return value >= 1000
        ? `${(value / 1000).toFixed(1)}K`
        : value.toLocaleString();
    default:
      return value.toString();
  }
};

export default function KPICard({ metric }: KPICardProps) {
  const isPositive = metric.changePercent >= 0;
  const changeColor = isPositive ? "text-success" : "text-danger";
  const changeIcon = isPositive ? "ri-arrow-up-line" : "ri-arrow-down-line";

  return (
    <Card className="custom-card kpi-card">
      <Card.Body className="p-4">
        <div className="d-flex flex-column">
          <span className="text-muted fs-12 text-uppercase fw-medium mb-2">
            {metric.label}
          </span>
          <div className="d-flex align-items-end justify-content-between">
            <h3 className="mb-0 fw-semibold kpi-value">
              {formatValue(metric.value, metric.format)}
            </h3>
            <div className={`d-flex align-items-center ${changeColor}`}>
              <i className={`${changeIcon} fs-16 me-1`}></i>
              <span className="fw-medium">
                {isPositive ? "+" : ""}
                {metric.changePercent.toFixed(1)}%
              </span>
            </div>
          </div>
          <span className="text-muted fs-11 mt-2">vs. Last Year</span>
        </div>
      </Card.Body>
    </Card>
  );
}
