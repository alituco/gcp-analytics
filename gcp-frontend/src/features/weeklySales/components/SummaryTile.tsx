import React from "react";
import { Card } from "react-bootstrap";

interface SummaryTileProps {
  title: string;
  value: string;
  changePercent?: number;
  changeLabel?: string;
  industryChangePercent?: number;
  subtitle?: string;
  icon: React.ReactNode;
  iconBgColor: string;
}

export default function SummaryTile({
  title,
  value,
  changePercent,
  changeLabel = "vs last week",
  industryChangePercent,
  subtitle,
  icon,
  iconBgColor,
}: SummaryTileProps) {
  const isPositive = changePercent !== undefined && changePercent >= 0;
  const showChange = changePercent !== undefined;
  const isIndustryPositive =
    industryChangePercent !== undefined && industryChangePercent >= 0;
  const showIndustry = industryChangePercent !== undefined;

  return (
    <Card className="custom-card h-100">
      <Card.Body className="p-4">
        <div className="d-flex justify-content-between align-items-start">
          <div className="flex-grow-1">
            <span className="text-muted fs-13 d-block mb-2">{title}</span>
            <h2 className="fw-semibold mb-2" style={{ fontSize: "1.75rem" }}>
              {value}
            </h2>
            {showChange && (
              <div className="d-flex align-items-center gap-1 mb-1">
                <span
                  className={`d-inline-flex align-items-center ${
                    isPositive ? "text-success" : "text-danger"
                  }`}
                >
                  <i
                    className={`ri-arrow-${isPositive ? "up" : "down"}-s-line fs-16`}
                  ></i>
                  <span className="fw-medium">
                    {isPositive ? "+" : ""}
                    {changePercent.toFixed(1)}%
                  </span>
                </span>
                <span className="text-muted fs-12">{changeLabel}</span>
              </div>
            )}
            {showIndustry && (
              <div className="d-flex align-items-center gap-1">
                <span
                  className={`d-inline-flex align-items-center ${
                    isIndustryPositive ? "text-success" : "text-danger"
                  }`}
                >
                  <i
                    className={`ri-arrow-${isIndustryPositive ? "up" : "down"}-s-line fs-16`}
                  ></i>
                  <span className="fw-medium">
                    {isIndustryPositive ? "+" : ""}
                    {industryChangePercent.toFixed(1)}%
                  </span>
                </span>
                <span className="text-muted fs-12">vs industry this week</span>
              </div>
            )}
            {subtitle && (
              <span className="text-muted fs-12 d-block mt-2">{subtitle}</span>
            )}
          </div>
          <div
            className="d-flex align-items-center justify-content-center rounded-circle"
            style={{
              width: "48px",
              height: "48px",
              backgroundColor: iconBgColor,
              flexShrink: 0,
            }}
          >
            {icon}
          </div>
        </div>
      </Card.Body>
    </Card>
  );
}
