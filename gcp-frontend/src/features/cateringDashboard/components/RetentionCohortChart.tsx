import React from "react";
import { Card } from "react-bootstrap";
import type { CohortRow } from "../types";

interface Props {
  cohorts: CohortRow[];
}

function getCellColor(value: number | null): string {
  if (value === null) return "transparent";
  if (value >= 80) return "rgba(16,185,129,0.75)";
  if (value >= 60) return "rgba(16,185,129,0.45)";
  if (value >= 40) return "rgba(245,158,11,0.45)";
  if (value >= 20) return "rgba(239,68,68,0.35)";
  return "rgba(239,68,68,0.2)";
}

function getCellTextColor(value: number | null): string {
  if (value === null) return "transparent";
  if (value >= 60) return "#fff";
  if (value >= 30) return "#fff";
  return "#cdd5e0";
}

const RetentionCohortChart: React.FC<Props> = ({ cohorts }) => {
  const maxMonths = Math.max(...cohorts.map((c) => c.retention.length));
  const monthHeaders = Array.from({ length: maxMonths }, (_, i) =>
    i === 0 ? "M0" : `M+${i}`,
  );

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-heatmap-line me-2 text-warning" />
          Cohort Retention
        </Card.Title>
        <div className="d-flex align-items-center gap-3 mt-1">
          <span style={{ fontSize: "0.68rem", color: "#6e829f" }}>
            % of cohort still ordering each month
          </span>
          <div className="d-flex align-items-center gap-2">
            {[
              { label: "≥80%", color: "rgba(16,185,129,0.75)" },
              { label: "60%", color: "rgba(16,185,129,0.45)" },
              { label: "40%", color: "rgba(245,158,11,0.45)" },
              { label: "<40%", color: "rgba(239,68,68,0.35)" },
            ].map((item) => (
              <span
                key={item.label}
                className="d-flex align-items-center gap-1"
                style={{ fontSize: "0.67rem", color: "#6e829f" }}
              >
                <span
                  style={{
                    display: "inline-block",
                    width: 10,
                    height: 10,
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
            fontSize: "0.73rem",
            borderCollapse: "separate",
            borderSpacing: "3px",
            width: "100%",
          }}
        >
          <thead>
            <tr>
              <th
                style={{
                  color: "#6e829f",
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
                  color: "#6e829f",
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
                    color: "#6e829f",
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
                    color: "#cdd5e0",
                    paddingRight: 12,
                    paddingBottom: 3,
                    whiteSpace: "nowrap",
                  }}
                >
                  {row.month}
                </td>
                <td
                  style={{
                    color: "#6e829f",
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
                          fontSize: "0.71rem",
                        }}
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
    </Card>
  );
};

export default RetentionCohortChart;
