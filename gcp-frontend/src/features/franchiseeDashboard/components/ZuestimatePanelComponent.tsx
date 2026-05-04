import React from "react";
import { Badge, Card, Table } from "react-bootstrap";
import type { ZuestimateSummary } from "./FranchiseeDashboard";

interface Props {
  zeustimate: ZuestimateSummary[];
}

function fmtAuv(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function VarianceBadge({ pct }: { pct: number | null }) {
  if (pct == null) return <span style={{ color: "#e5e7eb" }}>—</span>;
  const abs = Math.abs(pct).toFixed(1);
  const sign = pct >= 0 ? "+" : "-";

  let color: string;
  let bg: string;
  if (pct > 20) {
    color = "#10b981";
    bg = "rgba(16,185,129,0.12)";
  } else if (pct >= 10) {
    color = "#3b82f6";
    bg = "rgba(59,130,246,0.12)";
  } else if (pct >= -10) {
    color = "#e5e7eb";
    bg = "rgba(255,255,255,0.06)";
  } else if (pct >= -20) {
    color = "#f59e0b";
    bg = "rgba(245,158,11,0.12)";
  } else {
    color = "#ef4444";
    bg = "rgba(239,68,68,0.12)";
  }

  return (
    <span
      style={{
        display: "inline-block",
        padding: "2px 8px",
        borderRadius: 4,
        background: bg,
        color,
        fontSize: "0.75rem",
        fontWeight: 600,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {sign}
      {abs}%
    </span>
  );
}

function StatusBadge({ pct }: { pct: number | null }) {
  if (pct == null)
    return (
      <Badge bg="secondary" style={{ fontSize: "0.65rem" }}>
        No Actuals
      </Badge>
    );
  if (pct > 20)
    return (
      <Badge bg="success" style={{ fontSize: "0.65rem" }}>
        Outperforming
      </Badge>
    );
  if (pct >= 10)
    return (
      <Badge bg="info" style={{ fontSize: "0.65rem" }}>
        Ahead
      </Badge>
    );
  if (pct >= -10)
    return (
      <Badge bg="secondary" style={{ fontSize: "0.65rem" }}>
        On Track
      </Badge>
    );
  if (pct >= -20)
    return (
      <Badge bg="warning" style={{ fontSize: "0.65rem" }}>
        Below
      </Badge>
    );
  return (
    <Badge bg="danger" style={{ fontSize: "0.65rem" }}>
      Underperforming
    </Badge>
  );
}

const ZuestimatePanelComponent: React.FC<Props> = ({ zeustimate }) => (
  <Card className="custom-card">
    <Card.Header className="d-flex align-items-center justify-content-between">
      <Card.Title as="h6" className="mb-0 fw-semibold">
        <i className="ri-line-chart-fill me-2" style={{ color: "#8b5cf6" }} />
        SiteZeus AUV Forecast
      </Card.Title>
      <span
        style={{
          fontSize: "0.68rem",
          color: "#e5e7eb",
          background: "rgba(139,92,246,0.1)",
          border: "1px solid rgba(139,92,246,0.2)",
          padding: "2px 8px",
          borderRadius: 4,
        }}
      >
        {zeustimate[0]?.dataAsOf ?? ""}
      </span>
    </Card.Header>
    <Card.Body className="p-0">
      <div style={{ overflowX: "auto" }}>
        <Table hover size="sm" className="mb-0" style={{ fontSize: "0.8rem" }}>
          <thead>
            <tr
              style={{
                background: "rgba(255,255,255,0.03)",
                color: "#e5e7eb",
                borderBottom: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <th className="ps-3 py-2 fw-semibold">Store</th>
              <th className="py-2 fw-semibold" style={{ textAlign: "right" }}>
                Predicted AUV
              </th>
              <th className="py-2 fw-semibold" style={{ textAlign: "right" }}>
                Actual AUV
              </th>
              <th className="py-2 fw-semibold" style={{ textAlign: "right" }}>
                Conf. Band
              </th>
              <th className="py-2 fw-semibold" style={{ textAlign: "right" }}>
                Variance
              </th>
              <th className="pe-3 py-2 fw-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {zeustimate.map((z) => (
              <tr
                key={z.storeId}
                style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}
              >
                <td
                  className="ps-3 py-2 fw-semibold"
                  style={{ color: "#cdd5e0" }}
                >
                  {z.storeName}
                </td>
                <td
                  className="py-2"
                  style={{ textAlign: "right", color: "#e5e7eb" }}
                >
                  {fmtAuv(z.predictedAuv)}
                </td>
                <td
                  className="py-2"
                  style={{ textAlign: "right", color: "#cdd5e0" }}
                >
                  {fmtAuv(z.actualAuv)}
                </td>
                <td
                  className="py-2"
                  style={{ textAlign: "right", color: "#e5e7eb" }}
                >
                  {z.confidenceLow != null && z.confidenceHigh != null ? (
                    <span style={{ fontSize: "0.72rem" }}>
                      {fmtAuv(z.confidenceLow)} – {fmtAuv(z.confidenceHigh)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="py-2" style={{ textAlign: "right" }}>
                  <VarianceBadge pct={z.variancePct} />
                </td>
                <td className="pe-3 py-2">
                  <StatusBadge pct={z.variancePct} />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card.Body>
  </Card>
);

export default ZuestimatePanelComponent;
