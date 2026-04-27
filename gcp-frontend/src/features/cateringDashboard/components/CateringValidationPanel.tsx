/**
 * CateringValidationPanel
 *
 * Shows per-store cross-reference match rates between EzCater, OLO, and PlumPOS.
 * Color-codes match rate: green ≥ 90%, yellow 70–90%, red < 70%.
 */
import React, { useState } from "react";
import { Card, Table, Badge } from "react-bootstrap";
import type { BackendValidationRow } from "../api/cateringApi";

interface Props {
  validation: BackendValidationRow[];
}

const matchBadge = (rate: number) => {
  if (rate >= 90)
    return (
      <Badge bg="success" style={{ fontSize: "0.7rem" }}>
        {rate.toFixed(1)}%
      </Badge>
    );
  if (rate >= 70)
    return (
      <Badge bg="warning" text="dark" style={{ fontSize: "0.7rem" }}>
        {rate.toFixed(1)}%
      </Badge>
    );
  return (
    <Badge bg="danger" style={{ fontSize: "0.7rem" }}>
      {rate.toFixed(1)}%
    </Badge>
  );
};

const fmt = (n: number) =>
  n >= 1_000 ? `$${(n / 1_000).toFixed(1)}K` : `$${n.toFixed(0)}`;

const CateringValidationPanel: React.FC<Props> = ({ validation }) => {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? validation : validation.slice(0, 10);

  const totals = validation.reduce(
    (acc, r) => {
      acc.ezcater += r.ezcater_orders;
      acc.matched += r.olo_matched;
      acc.unmatched += r.olo_unmatched;
      acc.food += r.total_food_revenue;
      acc.due += r.total_caterer_due;
      return acc;
    },
    { ezcater: 0, matched: 0, unmatched: 0, food: 0, due: 0 },
  );
  const overallRate = totals.ezcater
    ? (totals.matched / totals.ezcater) * 100
    : 0;

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <div>
          <Card.Title as="h6" className="mb-0 fw-semibold">
            <i className="ri-git-merge-line me-2 text-info" />
            Order Validation — EzCater ↔ OLO ↔ PlumPOS
          </Card.Title>
          <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
            {totals.matched}/{totals.ezcater} orders matched (
            {overallRate.toFixed(1)}%) across {validation.length} locations
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          {matchBadge(overallRate)}
          <span style={{ fontSize: "0.7rem", color: "#6e829f" }}>overall</span>
        </div>
      </Card.Header>

      <Card.Body className="p-0">
        <div style={{ overflowX: "auto" }}>
          <Table size="sm" className="mb-0" style={{ fontSize: "0.78rem" }}>
            <thead>
              <tr
                style={{
                  background: "rgba(255,255,255,0.03)",
                  color: "#6e829f",
                }}
              >
                <th className="px-3 py-2">Store</th>
                <th className="px-3 py-2 text-end">EzCater</th>
                <th className="px-3 py-2 text-end">OLO Match</th>
                <th className="px-3 py-2 text-end">Unmatched</th>
                <th className="px-3 py-2 text-center">Match Rate</th>
                <th className="px-3 py-2 text-end">Food Rev</th>
                <th className="px-3 py-2 text-end">Net Due</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={i}
                  style={{
                    borderBottom: "1px solid rgba(255,255,255,0.04)",
                    background:
                      i % 2 === 0 ? "transparent" : "rgba(255,255,255,0.01)",
                  }}
                >
                  <td className="px-3 py-2" style={{ color: "#cdd5e0" }}>
                    {r.store_name ?? r.store_number ?? "Unknown"}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{ color: "#6e829f" }}
                  >
                    {r.ezcater_orders}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{ color: "#10b981" }}
                  >
                    {r.olo_matched}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{
                      color: r.olo_unmatched > 0 ? "#f59e0b" : "#6e829f",
                    }}
                  >
                    {r.olo_unmatched > 0 ? r.olo_unmatched : "—"}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {matchBadge(r.match_rate ?? 0)}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{ color: "#cdd5e0" }}
                  >
                    {fmt(r.total_food_revenue)}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{ color: "#34d399" }}
                  >
                    {fmt(r.total_caterer_due)}
                  </td>
                </tr>
              ))}

              {/* Totals row */}
              <tr
                style={{
                  background: "rgba(99,102,241,0.06)",
                  borderTop: "1px solid rgba(99,102,241,0.2)",
                }}
              >
                <td
                  className="px-3 py-2 fw-semibold"
                  style={{ color: "#cdd5e0" }}
                >
                  All Stores
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#6e829f" }}
                >
                  {totals.ezcater}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#10b981" }}
                >
                  {totals.matched}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{
                    color: totals.unmatched > 0 ? "#f59e0b" : "#6e829f",
                  }}
                >
                  {totals.unmatched > 0 ? totals.unmatched : "—"}
                </td>
                <td className="px-3 py-2 text-center">
                  {matchBadge(overallRate)}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#cdd5e0" }}
                >
                  {fmt(totals.food)}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#34d399" }}
                >
                  {fmt(totals.due)}
                </td>
              </tr>
            </tbody>
          </Table>
        </div>

        {validation.length > 10 && (
          <div className="px-3 py-2 text-center">
            <button
              onClick={() => setShowAll((v) => !v)}
              style={{
                background: "none",
                border: "none",
                color: "#6366f1",
                fontSize: "0.75rem",
                cursor: "pointer",
              }}
            >
              {showAll ? "Show less" : `Show all ${validation.length} stores`}
            </button>
          </div>
        )}
      </Card.Body>
    </Card>
  );
};

export default CateringValidationPanel;
