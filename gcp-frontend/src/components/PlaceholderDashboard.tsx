/**
 * PlaceholderDashboard
 *
 * Drop-in placeholder for dashboards that are planned but not yet built.
 * Shows what will be there and whether it's blocked or just in progress.
 */
import React from "react";
import { Card, Col, Row, Badge } from "react-bootstrap";

export type PlannedSection = {
  title: string;
  description: string;
  icon: string;
  status: "in_progress" | "blocked" | "planned";
  blocker?: string; // only shown if status === "blocked"
};

interface Props {
  title: string;
  subtitle?: string;
  icon?: string;
  plannedSections: PlannedSection[];
}

const STATUS_CONFIG = {
  in_progress: {
    label: "In Progress",
    bg: "rgba(99,102,241,0.15)",
    border: "rgba(99,102,241,0.3)",
    badgeBg: "#6366f1",
    icon: "ri-loader-4-line",
    color: "#818cf8",
  },
  blocked: {
    label: "Blocked",
    bg: "rgba(239,68,68,0.08)",
    border: "rgba(239,68,68,0.25)",
    badgeBg: "#ef4444",
    icon: "ri-lock-line",
    color: "#f87171",
  },
  planned: {
    label: "Planned",
    bg: "rgba(255,255,255,0.03)",
    border: "rgba(255,255,255,0.08)",
    badgeBg: "#475569",
    icon: "ri-calendar-line",
    color: "#6e829f",
  },
};

const PlaceholderDashboard: React.FC<Props> = ({
  title,
  subtitle,
  icon = "ri-layout-grid-line",
  plannedSections,
}) => {
  return (
    <div>
      {/* Header */}
      <div className="d-flex align-items-center gap-3 mb-4">
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: 10,
            background: "rgba(99,102,241,0.15)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <i className={`${icon} fs-4`} style={{ color: "#818cf8" }} />
        </div>
        <div>
          <h5 className="mb-0 fw-semibold" style={{ color: "#cdd5e0" }}>
            {title}
          </h5>
          {subtitle && (
            <div style={{ fontSize: "0.8rem", color: "#6e829f", marginTop: 2 }}>
              {subtitle}
            </div>
          )}
        </div>
      </div>

      {/* Notice banner */}
      <div
        className="mb-4 p-3 rounded d-flex align-items-center gap-3"
        style={{
          background: "rgba(99,102,241,0.08)",
          border: "1px solid rgba(99,102,241,0.2)",
          fontSize: "0.82rem",
          color: "#a5b4fc",
        }}
      >
        <i className="ri-information-line fs-5 flex-shrink-0" />
        <span>
          This dashboard is under active development. The sections below show
          what&apos;s planned — blocked items are waiting on external data
          sources.
        </span>
      </div>

      {/* Section cards */}
      <Row className="g-3">
        {plannedSections.map((section, i) => {
          const cfg = STATUS_CONFIG[section.status];
          return (
            <Col key={i} xs={12} md={6} xl={4}>
              <Card
                className="custom-card h-100"
                style={{
                  background: cfg.bg,
                  border: `1px solid ${cfg.border}`,
                }}
              >
                <Card.Body className="p-3">
                  <div className="d-flex align-items-start justify-content-between mb-2">
                    <div className="d-flex align-items-center gap-2">
                      <i
                        className={`${section.icon} fs-5`}
                        style={{ color: cfg.color }}
                      />
                      <span
                        className="fw-semibold"
                        style={{ fontSize: "0.85rem", color: "#cdd5e0" }}
                      >
                        {section.title}
                      </span>
                    </div>
                    <Badge
                      style={{
                        background: cfg.badgeBg,
                        fontSize: "0.65rem",
                        fontWeight: 500,
                        flexShrink: 0,
                      }}
                    >
                      <i className={`${cfg.icon} me-1`} />
                      {cfg.label}
                    </Badge>
                  </div>

                  <p
                    style={{
                      fontSize: "0.78rem",
                      color: "#6e829f",
                      marginBottom: section.blocker ? 8 : 0,
                      lineHeight: 1.5,
                    }}
                  >
                    {section.description}
                  </p>

                  {section.blocker && (
                    <div
                      style={{
                        fontSize: "0.72rem",
                        color: "#f87171",
                        background: "rgba(239,68,68,0.1)",
                        borderRadius: 4,
                        padding: "4px 8px",
                      }}
                    >
                      <i className="ri-error-warning-line me-1" />
                      {section.blocker}
                    </div>
                  )}
                </Card.Body>
              </Card>
            </Col>
          );
        })}
      </Row>
    </div>
  );
};

export default PlaceholderDashboard;
