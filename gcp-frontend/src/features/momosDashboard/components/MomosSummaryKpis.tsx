/**
 * MomosSummaryKpis
 *
 * Row of KPI cards: avg Momos score, avg rating, total reviews,
 * avg CSAT, avg reply rate, avg resolution rate.
 */
import React from "react";
import { Card, Col, Row } from "react-bootstrap";
import type { BackendMomosSummary } from "../api/momosApi";

interface Props {
  summary: BackendMomosSummary | null;
}

interface KpiDef {
  label: string;
  value: string;
  sub?: string;
  icon: string;
  color: string;
}

const MomosSummaryKpis: React.FC<Props> = ({ summary }) => {
  if (!summary) return null;

  const fmtPct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
  const fmtNum = (v: number) => v.toLocaleString();

  const kpis: KpiDef[] = [
    {
      label: "Avg Momos Score",
      value:
        summary.avg_momos_score !== null
          ? summary.avg_momos_score.toFixed(0)
          : "—",
      sub: "/ 181 max",
      icon: "ri-trophy-line",
      color: "#f59e0b",
    },
    {
      label: "Avg Guest Rating",
      value: summary.avg_rating.toFixed(2),
      sub: "/ 5.0 ★",
      icon: "ri-star-half-line",
      color: "#f59e0b",
    },
    {
      label: "Total Reviews",
      value: fmtNum(summary.total_reviews),
      sub: `${summary.store_count} locations`,
      icon: "ri-chat-3-line",
      color: "#6366f1",
    },
    {
      label: "Avg CSAT",
      value: fmtPct(summary.avg_csat),
      icon: "ri-emotion-happy-line",
      color: "#10b981",
    },
    {
      label: "Avg Reply Rate",
      value: fmtPct(summary.avg_reply_rate),
      icon: "ri-reply-line",
      color: "#8b5cf6",
    },
    {
      label: "Avg Resolve Rate",
      value: fmtPct(summary.avg_resolution_rate),
      icon: "ri-checkbox-circle-line",
      color: "#10b981",
    },
  ];

  return (
    <Row className="g-3 mb-4">
      {kpis.map((k, i) => (
        <Col key={i} xs={12} sm={6} md={4} lg={2}>
          <Card className="custom-card h-100">
            <Card.Body className="p-3">
              <div className="d-flex align-items-center gap-2 mb-2">
                <i className={`${k.icon} fs-5`} style={{ color: k.color }} />
                <div style={{ fontSize: "0.68rem", color: "#6e829f" }}>
                  {k.label}
                </div>
              </div>
              <div
                className="fw-bold"
                style={{
                  fontSize: "1.2rem",
                  color: "#cdd5e0",
                  lineHeight: 1.2,
                }}
              >
                {k.value}
              </div>
              {k.sub && (
                <div
                  style={{
                    fontSize: "0.68rem",
                    color: "#6e829f",
                    marginTop: 2,
                  }}
                >
                  {k.sub}
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>
      ))}
    </Row>
  );
};

export default MomosSummaryKpis;
