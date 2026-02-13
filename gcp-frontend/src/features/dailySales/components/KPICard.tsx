import React from "react";
import { Card } from "react-bootstrap";
import type { KPIMetric } from "../types";
import CircularProgress from "./CircularProgress";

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

  const hasIndustryComparison = metric.changePercentIndustry !== undefined;
  const isIndustryPositive =
    hasIndustryComparison && metric.changePercentIndustry! >= 0;
  const industryColor = isIndustryPositive ? "text-success" : "text-danger";
  const industryIcon = isIndustryPositive
    ? "ri-arrow-up-line"
    : "ri-arrow-down-line";

  const hasBudget = metric.budgetPercent !== undefined;

  return (
    <Card className="custom-card kpi-card">
      <Card.Body className="p-4">
        <div className="d-flex justify-content-between">
          {/* Left side - Main content */}
          <div className="d-flex flex-column flex-grow-1">
            <span className="text-muted fs-12 text-uppercase fw-medium mb-2">
              {metric.label}
            </span>
            <h3 className="mb-0 fw-semibold kpi-value">
              {formatValue(metric.value, metric.format)}
            </h3>

            {/* vs. LY */}
            <div className="d-flex align-items-center mt-2">
              <div className={`d-flex align-items-center ${changeColor}`}>
                <i className={`${changeIcon} fs-14 me-1`}></i>
                <span className="fw-medium fs-12">
                  {isPositive ? "+" : ""}
                  {metric.changePercent.toFixed(1)}%
                </span>
              </div>
              <span className="text-muted fs-11 ms-2">vs. LY</span>
            </div>

            {/* vs. Industry */}
            {hasIndustryComparison && (
              <div className="d-flex align-items-center mt-1">
                <div className={`d-flex align-items-center ${industryColor}`}>
                  <i className={`${industryIcon} fs-14 me-1`}></i>
                  <span className="fw-medium fs-12">
                    {isIndustryPositive ? "+" : ""}
                    {metric.changePercentIndustry!.toFixed(1)}%
                  </span>
                </div>
                <span className="text-muted fs-11 ms-2">vs. Industry</span>
              </div>
            )}
          </div>

          {/* Right side - Circular Progress (only for Sales and Traffic) */}
          {hasBudget && (
            <div className="d-flex align-items-center ms-3">
              <CircularProgress percent={metric.budgetPercent!} />
            </div>
          )}
        </div>
      </Card.Body>
    </Card>
  );
}
