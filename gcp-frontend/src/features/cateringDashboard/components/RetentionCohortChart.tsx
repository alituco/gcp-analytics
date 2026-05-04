import React, { useState } from "react";
import { Card } from "react-bootstrap";
import type { CohortRow } from "../types";

interface Props {
  cohorts: CohortRow[];
}

interface TooltipState {
  x: number;
  y: number;
  cohortMonth: string;
  cohortSize: number;
  monthIndex: number;
  value: number;
}

function getCellColor(value: number | null): string {
  if (value === null) return "transparent";
  if (value >= 80) return "rgba(16,185,129,0.78)";
  if (value >= 60) return "rgba(16,185,129,0.48)";
  if (value >= 40) return "rgba(245,158,11,0.48)";
  if (value >= 20) return "rgba(239,68,68,0.38)";
  return "rgba(239,68,68,0.22)";
}

function getCellTextColor(value: number | null): string {
  if (value === null) return "transparent";
  if (value >= 40) return "#fff";
  return "#e8eaf0";
}

function buildTooltip(state: TooltipState): string {
  const { cohortMonth, cohortSize, monthIndex, value } = state;
  const retained = Math.round((value / 100) * cohortSize);
  if (monthIndex === 0) {
    return `Starting cohort for ${cohortMonth} — all ${cohortSize} customers who first ordered catering that month.`;
  }
  return `${value.toFixed(0)}% retention — ${retained} of the ${cohortSize} customers who first ordered in ${cohortMonth} were still ordering ${monthIndex} month${monthIndex !== 1 ? "s" : ""} later.`;
}

const RetentionCohortChart: React.FC<Props> = ({ cohorts }) => {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  if (cohorts.length === 0) {
    return (
      <Card
        className="custom-card"
        style={{ border: "1px solid rgba(255,255,255,0.06)" }}
      >
        <Card.Header>
          <Card.Title
            as="h6"
            className="mb-0 fw-semibold"
            style={{ color: "#e8eaf0" }}
          >
            <i className="ri-heatmap-line me-2 text-warning" />
            Cohort Retention
          </Card.Title>
        </Card.Header>
        <Card.Body
          className="p-3 text-center"
          style={{ fontSize: "0.8rem", color: "#6b7280" }}
        >
          Loading cohort data…
        </Card.Body>
      </Card>
    );
  }

  const maxMonths = Math.max(...cohorts.map((c) => c.retention.length));
  const monthHeaders = Array.from({ length: maxMonths }, (_, i) =>
    i === 0 ? "M0" : `M+${i}`,
  );

  return (
    <Card
      className="custom-card"
      style={{ border: "1px solid rgba(255,255,255,0.06)" }}
    >
      <Card.Header>
        <Card.Title
          as="h6"
          className="mb-0 fw-semibold"
          style={{ color: "#e8eaf0" }}
        >
          <i className="ri-heatmap-line me-2 text-warning" />
          Cohort Retention
        </Card.Title>
        <div className="d-flex align-items-center gap-3 mt-1">
          <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>
            % of cohort still ordering · hover a cell for explanation
          </span>
          <div className="d-flex align-items-center gap-2">
            {[
              { label: "≥80%", color: "rgba(16,185,129,0.78)" },
              { label: "60%", color: "rgba(16,185,129,0.48)" },
              { label: "40%", color: "rgba(245,158,11,0.48)" },
              { label: "<40%", color: "rgba(239,68,68,0.38)" },
            ].map((item) => (
              <span
                key={item.label}
                className="d-flex align-items-center gap-1"
                style={{ fontSize: "0.66rem", color: "#6b7280" }}
              >
                <span
                  style={{
                    display: "inline-block",
                    width: 9,
                    height: 9,
                    borderRadius: 2,
                    background: item.color,
                  }}
                />
                {item.label}
              </span>
            ))}
          </div>
        </div>
      </Card.Header>

      <Card.Body className="p-3" style={{ overflowX: "auto" }}>
        <table
          className="mb-0"
          style={{
            fontSize: "0.72rem",
            borderCollapse: "separate",
            borderSpacing: "3px",
            minWidth: 620,
            width: "100%",
          }}
        >
          <thead>
            <tr>
              <th
                style={{
                  color: "#6b7280",
                  fontWeight: "normal",
                  textAlign: "left",
                  paddingRight: 12,
                  paddingBottom: 6,
                  whiteSpace: "nowrap",
                }}
              >
                Cohort
              </th>
              <th
                style={{
                  color: "#6b7280",
                  fontWeight: "normal",
                  textAlign: "center",
                  paddingBottom: 6,
                  paddingRight: 8,
                  whiteSpace: "nowrap",
                }}
              >
                Size
              </th>
              {monthHeaders.map((h) => (
                <th
                  key={h}
                  style={{
                    color: "#6b7280",
                    fontWeight: "normal",
                    textAlign: "center",
                    paddingBottom: 6,
                    minWidth: 44,
                  }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cohorts.map((row) => (
              <tr key={row.month}>
                <td
                  style={{
                    color: "#e8eaf0",
                    paddingRight: 12,
                    paddingBottom: 3,
                    whiteSpace: "nowrap",
                  }}
                >
                  {row.month}
                </td>
                <td
                  style={{
                    color: "#9ca3af",
                    textAlign: "center",
                    paddingRight: 8,
                    paddingBottom: 3,
                  }}
                >
                  {row.cohortSize}
                </td>
                {monthHeaders.map((_, mi) => {
                  const val = row.retention[mi] ?? null;
                  return (
                    <td key={mi} style={{ paddingBottom: 3 }}>
                      <div
                        style={{
                          background: getCellColor(val),
                          color: getCellTextColor(val),
                          textAlign: "center",
                          borderRadius: 5,
                          padding: "4px 2px",
                          minWidth: 40,
                          fontWeight: val !== null ? 500 : "normal",
                          fontSize: "0.7rem",
                          cursor: val !== null ? "default" : "default",
                          transition: "filter 0.15s",
                        }}
                        onMouseEnter={
                          val !== null
                            ? (e) =>
                                setTooltip({
                                  x: e.clientX,
                                  y: e.clientY,
                                  cohortMonth: row.month,
                                  cohortSize: row.cohortSize,
                                  monthIndex: mi,
                                  value: val,
                                })
                            : undefined
                        }
                        onMouseMove={
                          val !== null
                            ? (e) =>
                                setTooltip((prev) =>
                                  prev
                                    ? { ...prev, x: e.clientX, y: e.clientY }
                                    : prev,
                                )
                            : undefined
                        }
                        onMouseLeave={() => setTooltip(null)}
                      >
                        {val !== null ? `${val.toFixed(0)}%` : "—"}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card.Body>

      {/* Tooltip portal */}
      {tooltip && (
        <div
          style={{
            position: "fixed",
            left: Math.min(tooltip.x + 14, window.innerWidth - 260),
            top: tooltip.y - 46,
            background: "#16161c",
            border: "1px solid rgba(255,255,255,0.09)",
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: "0.74rem",
            color: "#e8eaf0",
            maxWidth: 246,
            lineHeight: 1.5,
            pointerEvents: "none",
            zIndex: 9999,
            boxShadow: "0 6px 24px rgba(0,0,0,0.55)",
          }}
        >
          {buildTooltip(tooltip)}
        </div>
      )}
    </Card>
  );
};

export default RetentionCohortChart;
