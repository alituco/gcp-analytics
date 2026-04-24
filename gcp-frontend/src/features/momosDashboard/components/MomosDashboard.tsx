import React, { Fragment } from "react";
import { Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import MomosSummaryKpis from "./MomosSummaryKpis";
import MomosOpsScorecard from "./MomosOpsScorecard";
import MomosGuestSentiment from "./MomosGuestSentiment";
import { useMomosDashboard } from "../hooks/useMomosDashboard";

const MomosDashboard: React.FC = () => {
  const { loading, error, stores, summary, trend } = useMomosDashboard();

  return (
    <Fragment>
      <Seo title="Momos — Guest Sentiment & Ops Scorecard" />

      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-4">
        <div>
          <h5 className="mb-0 fw-semibold" style={{ color: "#cdd5e0" }}>
            Guest Sentiment &amp; Ops Scorecard
          </h5>
          <div className="d-flex align-items-center gap-2 mt-1">
            <i
              className="ri-store-2-line"
              style={{ color: "#6e829f", fontSize: "0.8rem" }}
            />
            <span style={{ fontSize: "0.78rem", color: "#6e829f" }}>
              Rusty Taco — powered by Momos
            </span>
            {summary && (
              <span
                style={{
                  fontSize: "0.72rem",
                  color: "#6e829f",
                  background: "rgba(255,255,255,0.05)",
                  borderRadius: 4,
                  padding: "1px 7px",
                }}
              >
                {summary.period_start} → {summary.period_end}
              </span>
            )}
          </div>
        </div>

        <div className="d-flex align-items-center gap-2">
          {loading && <Spinner size="sm" variant="secondary" />}
        </div>
      </div>

      {/* ── Error ─────────────────────────────────────────────────────────── */}
      {error && (
        <div
          className="mb-4 p-3 rounded"
          style={{
            background: "rgba(239,68,68,0.1)",
            border: "1px solid rgba(239,68,68,0.3)",
            color: "#f87171",
            fontSize: "0.85rem",
          }}
        >
          <i className="ri-error-warning-line me-2" />
          {error}
        </div>
      )}

      {/* ── KPI summary row ───────────────────────────────────────────────── */}
      <MomosSummaryKpis summary={summary} />

      {/* ── Ops Scorecard table ───────────────────────────────────────────── */}
      <div className="mb-4">
        <MomosOpsScorecard />
      </div>

      {/* ── Guest Sentiment charts ─────────────────────────────────────────── */}
      <MomosGuestSentiment stores={stores} trend={trend} />
    </Fragment>
  );
};

export default MomosDashboard;
