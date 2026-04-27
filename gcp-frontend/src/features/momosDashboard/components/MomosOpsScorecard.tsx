/**
 * MomosOpsScorecard
 *
 * Table showing per-store operational metrics from Momos:
 * rank, Momos score, reply rate, resolution rate, CSAT.
 * Color-coded: green is good, yellow is fair, red needs attention.
 */
import React, { useState } from "react";
import { Card, Table, Badge } from "react-bootstrap";
import { useMomosDashboard } from "../hooks/useMomosDashboard";
import type { MomosStore } from "../api/momosApi";

type Period = "7d" | "14d" | "30d" | "90d";

const PERIODS: { label: string; value: Period }[] = [
  { label: "7D", value: "7d" },
  { label: "14D", value: "14d" },
  { label: "30D", value: "30d" },
  { label: "90D", value: "90d" },
];

interface Props {
  stores?: MomosStore[];
}

const fmtRate = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const fmtScore = (v: number | null) => (v === null ? "—" : v.toFixed(0));
const fmtRating = (v: number) => v.toFixed(2);

function rateColor(v: number | null, good = 85, fair = 70): string {
  if (v === null) return "#6e829f";
  if (v >= good) return "#10b981";
  if (v >= fair) return "#f59e0b";
  return "#ef4444";
}

function rankBadge(rank: number | null) {
  if (rank === null) return <span style={{ color: "#6e829f" }}>—</span>;
  const bg =
    rank === 1 ? "#f59e0b" : rank <= 3 ? "#6366f1" : "rgba(255,255,255,0.08)";
  const color = rank <= 3 ? "#fff" : "#cdd5e0";
  return (
    <span
      style={{
        background: bg,
        color,
        borderRadius: 4,
        padding: "1px 7px",
        fontSize: "0.7rem",
        fontWeight: 600,
      }}
    >
      #{rank}
    </span>
  );
}

function ratingStars(avg: number) {
  const full = Math.round(avg);
  return (
    <span style={{ fontSize: "0.7rem", color: "#f59e0b", letterSpacing: 1 }}>
      {"★".repeat(Math.min(full, 5))}
      {"☆".repeat(Math.max(0, 5 - full))}
    </span>
  );
}

const MomosOpsScorecard: React.FC<Props> = ({ stores: storesProp }) => {
  const [showAll, setShowAll] = useState(false);
  const [period, setPeriod] = useState<Period>("30d");

  const { stores: hookStores, loading, summary } = useMomosDashboard(period);
  const stores = storesProp ?? hookStores;

  const sorted = [...stores].sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  const rows = showAll ? sorted : sorted.slice(0, 12);

  if (loading && !stores.length) {
    return (
      <Card className="custom-card">
        <Card.Body className="p-4 text-center" style={{ color: "#6e829f" }}>
          <div className="spinner-border spinner-border-sm me-2" />
          Loading Momos data…
        </Card.Body>
      </Card>
    );
  }

  if (!stores.length) {
    return (
      <Card className="custom-card">
        <Card.Body
          className="p-4 text-center"
          style={{ fontSize: "0.85rem", color: "#6e829f" }}
        >
          <i className="ri-bar-chart-grouped-line fs-3 mb-2 d-block" />
          No Momos data for this period. Run{" "}
          <code style={{ color: "#818cf8" }}>PlumPOS_data/momos_etl.py</code> to
          load ratings.
        </Card.Body>
      </Card>
    );
  }

  const periodStart = summary?.period_start ?? stores[0]?.periodStart ?? "—";
  const periodEnd = summary?.period_end ?? stores[0]?.periodEnd ?? "—";

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
        <div>
          <Card.Title as="h6" className="mb-0 fw-semibold">
            <i className="ri-trophy-line me-2 text-warning" />
            Ops Scorecard — Momos Rankings
          </Card.Title>
          <div style={{ fontSize: "0.72rem", color: "#6e829f", marginTop: 2 }}>
            {stores.length} locations · {periodStart} → {periodEnd}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          <div
            style={{
              display: "flex",
              background: "rgba(255,255,255,0.05)",
              borderRadius: 6,
              padding: 2,
              gap: 2,
            }}
          >
            {PERIODS.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                style={{
                  background: period === p.value ? "#6366f1" : "transparent",
                  color: period === p.value ? "#fff" : "#6e829f",
                  border: "none",
                  borderRadius: 4,
                  padding: "2px 10px",
                  fontSize: "0.7rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  transition: "all 0.15s",
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Badge bg="warning" text="dark" style={{ fontSize: "0.7rem" }}>
            Momos
          </Badge>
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
                <th className="px-3 py-2">Rank</th>
                <th className="px-3 py-2">Store</th>
                <th className="px-3 py-2 text-end">Score</th>
                <th className="px-3 py-2 text-center">Rating</th>
                <th className="px-3 py-2 text-end">Reviews</th>
                <th className="px-3 py-2 text-end">CSAT</th>
                <th className="px-3 py-2 text-end">Reply %</th>
                <th className="px-3 py-2 text-end">Resolve %</th>
                <th className="px-3 py-2 text-end">NPS</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s, i) => (
                <tr
                  key={s.outletId}
                  style={{
                    borderBottom: "1px solid rgba(255,255,255,0.04)",
                    background:
                      i % 2 === 0 ? "transparent" : "rgba(255,255,255,0.01)",
                  }}
                >
                  <td className="px-3 py-2">{rankBadge(s.rank)}</td>
                  <td className="px-3 py-2" style={{ color: "#cdd5e0" }}>
                    {s.storeName}
                  </td>
                  <td className="px-3 py-2 text-end">
                    <span style={{ color: "#818cf8", fontWeight: 600 }}>
                      {fmtScore(s.score)}
                    </span>
                    {s.scoreMax && (
                      <span style={{ color: "#6e829f", fontSize: "0.68rem" }}>
                        /{fmtScore(s.scoreMax)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span style={{ color: "#f59e0b", fontWeight: 600 }}>
                      {fmtRating(s.avgRating)}
                    </span>{" "}
                    {ratingStars(s.avgRating)}
                  </td>
                  <td
                    className="px-3 py-2 text-end"
                    style={{ color: "#6e829f" }}
                  >
                    {s.totalReviews.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-end">
                    <span style={{ color: rateColor(s.csat, 90, 75) }}>
                      {fmtRate(s.csat)}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-end">
                    <span style={{ color: rateColor(s.replyRate, 70, 50) }}>
                      {fmtRate(s.replyRate)}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-end">
                    <span
                      style={{ color: rateColor(s.resolutionRate, 85, 70) }}
                    >
                      {fmtRate(s.resolutionRate)}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-end">
                    <span
                      style={{
                        color:
                          s.nps === null
                            ? "#6e829f"
                            : s.nps >= 50
                              ? "#10b981"
                              : s.nps >= 0
                                ? "#f59e0b"
                                : "#ef4444",
                      }}
                    >
                      {s.nps === null ? "—" : s.nps.toFixed(0)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>

        {sorted.length > 12 && (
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
              {showAll ? "Show less" : `Show all ${sorted.length} stores`}
            </button>
          </div>
        )}
      </Card.Body>
    </Card>
  );
};

export default MomosOpsScorecard;
