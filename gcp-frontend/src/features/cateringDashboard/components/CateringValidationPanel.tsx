import React, { useState } from "react";
import { Card, Table } from "react-bootstrap";
import type { BackendValidationRow } from "../api/cateringApi";

interface Props {
  validation: BackendValidationRow[];
}

const fmt = (n: number) =>
  n >= 1_000 ? `$${(n / 1_000).toFixed(1)}K` : `$${n.toFixed(0)}`;

const nsmColor = (nsm: number) => {
  if (nsm > 100) return "#38bdf8"; // EzCater credit/adjustment — show distinctly
  if (nsm >= 80) return "#34d399";
  if (nsm >= 70) return "#fbbf24";
  return "#f87171";
};

const nsmDisplay = (nsm: number) =>
  nsm > 100 ? `${nsm.toFixed(1)}%*` : `${nsm.toFixed(1)}%`;

const CateringValidationPanel: React.FC<Props> = ({ validation }) => {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? validation : validation.slice(0, 10);

  const totals = validation.reduce(
    (acc, r) => {
      acc.ezcater += r.ezcater_orders;
      acc.matched += r.olo_matched;
      acc.food += r.total_food_revenue;
      acc.due += r.total_caterer_due;
      return acc;
    },
    { ezcater: 0, matched: 0, food: 0, due: 0 },
  );

  const overallNsm = totals.food > 0 ? (totals.due / totals.food) * 100 : 0;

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
          <i className="ri-git-merge-line me-2 text-info" />
          Order Validation — EzCater ↔ OLO ↔ PlumPOS
        </Card.Title>
        <div style={{ fontSize: "0.72rem", color: "#e5e7eb", marginTop: 3 }}>
          {totals.matched}/{totals.ezcater} orders synced to OLO · Net Sales
          Margin:{" "}
          <span style={{ color: nsmColor(overallNsm), fontWeight: 600 }}>
            {nsmDisplay(overallNsm)}
          </span>{" "}
          across {validation.length} locations
          {overallNsm > 100 && (
            <span
              style={{ marginLeft: 6, color: "#38bdf8", fontSize: "0.68rem" }}
              title="NSM exceeds 100% because EzCater applied credits or adjustments that increased caterer payout above the listed food revenue for this period."
            >
              * EzCater credit adj.
            </span>
          )}
        </div>
      </Card.Header>

      <Card.Body className="p-0">
        <div style={{ overflowX: "auto" }}>
          <Table size="sm" className="mb-0" style={{ fontSize: "0.78rem" }}>
            <thead>
              <tr
                style={{
                  background: "rgba(255,255,255,0.025)",
                  color: "#e5e7eb",
                }}
              >
                <th className="px-3 py-2" style={{ fontWeight: 500 }}>
                  Store
                </th>
                <th className="px-3 py-2 text-end" style={{ fontWeight: 500 }}>
                  EzCater
                </th>
                <th className="px-3 py-2 text-end" style={{ fontWeight: 500 }}>
                  OLO Synced
                </th>
                <th className="px-3 py-2 text-end" style={{ fontWeight: 500 }}>
                  Food Rev
                </th>
                <th className="px-3 py-2 text-end" style={{ fontWeight: 500 }}>
                  Net Due
                </th>
                <th
                  className="px-3 py-2 text-end"
                  style={{ fontWeight: 500 }}
                  title="Net Sales Margin = Net Due ÷ Food Revenue"
                >
                  NSM
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const nsm =
                  r.total_food_revenue > 0
                    ? (r.total_caterer_due / r.total_food_revenue) * 100
                    : 0;
                return (
                  <tr
                    key={i}
                    style={{
                      borderBottom: "1px solid rgba(255,255,255,0.035)",
                      background:
                        i % 2 === 0 ? "transparent" : "rgba(255,255,255,0.008)",
                    }}
                  >
                    <td className="px-3 py-2" style={{ color: "#e8eaf0" }}>
                      {r.store_name ?? r.store_number ?? "Unknown"}
                    </td>
                    <td
                      className="px-3 py-2 text-end"
                      style={{ color: "#e5e7eb" }}
                    >
                      {r.ezcater_orders}
                    </td>
                    <td
                      className="px-3 py-2 text-end"
                      style={{ color: "#34d399" }}
                    >
                      {r.olo_matched}
                    </td>
                    <td
                      className="px-3 py-2 text-end"
                      style={{ color: "#e8eaf0" }}
                    >
                      {fmt(r.total_food_revenue)}
                    </td>
                    <td
                      className="px-3 py-2 text-end"
                      style={{ color: "#34d399" }}
                    >
                      {fmt(r.total_caterer_due)}
                    </td>
                    <td className="px-3 py-2 text-end">
                      <span
                        style={{
                          fontWeight: 600,
                          color: nsmColor(nsm),
                          fontSize: "0.76rem",
                        }}
                        title={
                          nsm > 100
                            ? "NSM exceeds 100% — EzCater applied credits/adjustments that boosted caterer payout above listed food revenue."
                            : undefined
                        }
                      >
                        {nsmDisplay(nsm)}
                      </span>
                    </td>
                  </tr>
                );
              })}

              {/* Totals row */}
              <tr
                style={{
                  background: "rgba(99,102,241,0.05)",
                  borderTop: "1px solid rgba(99,102,241,0.18)",
                }}
              >
                <td
                  className="px-3 py-2 fw-semibold"
                  style={{ color: "#e8eaf0" }}
                >
                  All Stores
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#e5e7eb" }}
                >
                  {totals.ezcater}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#34d399" }}
                >
                  {totals.matched}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#e8eaf0" }}
                >
                  {fmt(totals.food)}
                </td>
                <td
                  className="px-3 py-2 text-end fw-semibold"
                  style={{ color: "#34d399" }}
                >
                  {fmt(totals.due)}
                </td>
                <td className="px-3 py-2 text-end">
                  <span
                    style={{
                      fontWeight: 700,
                      color: nsmColor(overallNsm),
                      fontSize: "0.76rem",
                    }}
                    title={
                      overallNsm > 100
                        ? "NSM exceeds 100% — EzCater applied credits/adjustments that boosted caterer payout above listed food revenue."
                        : undefined
                    }
                  >
                    {nsmDisplay(overallNsm)}
                  </span>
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
                fontSize: "0.74rem",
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
