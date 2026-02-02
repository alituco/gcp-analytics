import React, { useMemo } from "react";
import type { WidgetConfig } from "../../types";
import { getAggregatedValue } from "../../data/sampleData";
import { getFieldById } from "../../data/fieldRegistry";

interface KPIWidgetProps {
  widget: WidgetConfig;
}

function formatValue(value: number, format: string): string {
  switch (format) {
    case "currency":
      if (value >= 1000000) return `$${(value / 1000000).toFixed(2)}M`;
      if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
      return `$${value.toFixed(0)}`;
    case "percent":
      return `${value.toFixed(1)}%`;
    case "compact":
      if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
      if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
      return value.toFixed(0);
    default:
      return value.toLocaleString();
  }
}

export default function KPIWidget({ widget }: KPIWidgetProps) {
  const { primaryValue, comparisonValue, field, format } = useMemo(() => {
    const field = getFieldById(widget.primaryField);
    const format = widget.kpiOptions?.format || field?.dataType || "number";

    const primaryValue = getAggregatedValue(
      widget.dataSource,
      widget.primaryField,
      "last"
    );

    let comparisonValue: number | null = null;
    if (widget.kpiOptions?.comparisonField) {
      comparisonValue = getAggregatedValue(
        widget.dataSource,
        widget.kpiOptions.comparisonField,
        "last"
      );
    }

    return { primaryValue, comparisonValue, field, format };
  }, [widget]);

  const iconColor = widget.kpiOptions?.iconColor || "#8b5cf6";
  const icon = widget.kpiOptions?.icon || "ri-bar-chart-box-line";

  const changePercent = comparisonValue;
  const isPositive = changePercent !== null && changePercent >= 0;

  return (
    <div className="d-flex flex-column h-100 justify-content-between">
      <div className="d-flex justify-content-between align-items-start">
        <div>
          <div
            className="fw-semibold"
            style={{ fontSize: "1.75rem", lineHeight: 1.2 }}
          >
            {formatValue(primaryValue, format)}
          </div>
          {field && (
            <div className="text-muted fs-12 mt-1">{field.label}</div>
          )}
        </div>
        <div
          className="d-flex align-items-center justify-content-center rounded"
          style={{
            width: 48,
            height: 48,
            backgroundColor: `${iconColor}20`,
          }}
        >
          <i className={`${icon} fs-20`} style={{ color: iconColor }}></i>
        </div>
      </div>

      {changePercent !== null && (
        <div className="d-flex align-items-center gap-1 mt-2">
          <i
            className={`ri-arrow-${isPositive ? "up" : "down"}-line fs-14`}
            style={{ color: isPositive ? "#10b981" : "#ef4444" }}
          ></i>
          <span
            className="fs-12 fw-medium"
            style={{ color: isPositive ? "#10b981" : "#ef4444" }}
          >
            {Math.abs(changePercent).toFixed(1)}%
          </span>
          {widget.kpiOptions?.comparisonLabel && (
            <span className="text-muted fs-12">
              {widget.kpiOptions.comparisonLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
