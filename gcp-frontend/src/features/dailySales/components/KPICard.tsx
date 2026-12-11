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
    case "rating":
      return value > 0 ? value.toFixed(1) : "No reviews";
    default:
      return value.toString();
  }
};

export default function KPICard({ metric }: KPICardProps) {
  const changePercent = metric.changePercent;
  const isPositive = changePercent !== null && changePercent >= 0;
  const changeToneClass = isPositive ? "is-positive" : "is-negative";
  const changeIcon = isPositive ? "ri-arrow-up-line" : "ri-arrow-down-line";

  const hasBudget = metric.budgetPercent !== undefined;

  return (
    <Card className="custom-card kpi-card">
      <Card.Body className="kpi-card__body">
        <div className="kpi-card__layout">
          {/* Left side - Main content */}
          <div className="kpi-card__content">
            <span className="kpi-card__label">{metric.label}</span>
            <h3 className="kpi-card__value">
              {metric.format === "rating" ? (
                <span
                  className="d-inline-flex align-items-center"
                  style={{ gap: "7px" }}
                >
                  <i
                    className="ri-star-fill"
                    style={{
                      color: "#ff9500",
                      fontSize: "1.25rem",
                      display: "flex",
                      alignItems: "center",
                    }}
                  ></i>
                  <span>{formatValue(metric.value, metric.format)}</span>
                </span>
              ) : (
                formatValue(metric.value, metric.format)
              )}
            </h3>

            {/* vs. LY */}
            {metric.hideComparison ? (
              <div className="kpi-card__trend-row kpi-card__trend-row--primary text-muted">
                <span className="kpi-card__trend-meta">
                  {metric.supportingText ?? "Current Momos period"}
                </span>
              </div>
            ) : changePercent !== null ? (
              <div
                className={`kpi-card__trend-row kpi-card__trend-row--primary ${changeToneClass}`}
              >
                <i className={`${changeIcon} kpi-card__trend-icon`}></i>
                <span className="kpi-card__trend-value">
                  {isPositive ? "+" : ""}
                  {changePercent.toFixed(1)}%
                </span>
                <span className="kpi-card__trend-meta">
                  {metric.comparisonLabel ?? "vs LY"}
                </span>
              </div>
            ) : (
              <div className="kpi-card__trend-row kpi-card__trend-row--primary text-muted">
                <span className="kpi-card__trend-value">N/A</span>
                <span className="kpi-card__trend-meta">
                  {metric.comparisonLabel ?? "vs LY"}
                </span>
              </div>
            )}
          </div>

          {/* Right side - Circular Progress (only for Sales and Traffic) */}
          {hasBudget && (
            <div className="kpi-card__budget">
              <CircularProgress percent={metric.budgetPercent!} size={54} />
            </div>
          )}
        </div>
      </Card.Body>
    </Card>
  );
}
