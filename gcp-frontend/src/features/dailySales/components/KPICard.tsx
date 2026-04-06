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
  const changeToneClass = isPositive ? "is-positive" : "is-negative";
  const changeIcon = isPositive ? "ri-arrow-up-line" : "ri-arrow-down-line";

  const hasIndustryComparison = metric.changePercentIndustry !== undefined;
  const isIndustryPositive =
    hasIndustryComparison && metric.changePercentIndustry! >= 0;
  const industryToneClass = isIndustryPositive ? "is-positive" : "is-negative";
  const industryIcon = isIndustryPositive
    ? "ri-arrow-up-line"
    : "ri-arrow-down-line";

  const hasBudget = metric.budgetPercent !== undefined;

  return (
    <Card className="custom-card kpi-card">
      <Card.Body className="kpi-card__body">
        <div className="kpi-card__layout">
          {/* Left side - Main content */}
          <div className="kpi-card__content">
            <span className="kpi-card__label">{metric.label}</span>
            <h3 className="kpi-card__value">
              {formatValue(metric.value, metric.format)}
            </h3>

            {/* vs. LY */}
            <div
              className={`kpi-card__trend-row kpi-card__trend-row--primary ${changeToneClass}`}
            >
              <i className={`${changeIcon} kpi-card__trend-icon`}></i>
              <span className="kpi-card__trend-value">
                {isPositive ? "+" : ""}
                {metric.changePercent.toFixed(1)}%
              </span>
              <span className="kpi-card__trend-meta">vs LY</span>
            </div>

            {/* vs. Industry */}
            {hasIndustryComparison && (
              <div
                className={`kpi-card__trend-row kpi-card__trend-row--secondary ${industryToneClass}`}
              >
                <i className={`${industryIcon} kpi-card__trend-icon`}></i>
                <span className="kpi-card__trend-value">
                  {isIndustryPositive ? "+" : ""}
                  {metric.changePercentIndustry!.toFixed(1)}%
                </span>
                <span className="kpi-card__trend-meta">vs Industry</span>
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
