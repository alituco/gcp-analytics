import React from "react";
import { Card } from "react-bootstrap";
import type { AlertItem } from "../types";

interface Props {
  alerts: AlertItem[];
}

const severityConfig = {
  danger: {
    color: "#ef4444",
    bg: "rgba(239,68,68,0.08)",
    border: "rgba(239,68,68,0.2)",
    icon: "ri-error-warning-fill",
  },
  warning: {
    color: "#f59e0b",
    bg: "rgba(245,158,11,0.08)",
    border: "rgba(245,158,11,0.2)",
    icon: "ri-alert-fill",
  },
  info: {
    color: "#3b82f6",
    bg: "rgba(59,130,246,0.08)",
    border: "rgba(59,130,246,0.2)",
    icon: "ri-information-fill",
  },
  success: {
    color: "#10b981",
    bg: "rgba(16,185,129,0.08)",
    border: "rgba(16,185,129,0.2)",
    icon: "ri-checkbox-circle-fill",
  },
};

const AlertsPanel: React.FC<Props> = ({ alerts }) => (
  <Card className="custom-card h-100">
    <Card.Header>
      <Card.Title as="h6" className="mb-0 fw-semibold">
        <i className="ri-notification-3-line me-2 text-warning" />
        Alerts &amp; Insights
      </Card.Title>
    </Card.Header>
    <Card.Body
      className="p-3 d-flex flex-column gap-2"
      style={{ overflowY: "auto" }}
    >
      {alerts.length === 0 ? (
        <div
          className="d-flex flex-column align-items-center justify-content-center h-100"
          style={{
            color: "#e5e7eb",
            fontSize: "0.82rem",
            gap: 8,
            opacity: 0.5,
          }}
        >
          <i
            className="ri-notification-off-line"
            style={{ fontSize: "1.6rem" }}
          />
          No active alerts
        </div>
      ) : (
        alerts.map((alert) => {
          const cfg = severityConfig[alert.severity];
          return (
            <div
              key={alert.id}
              className="rounded-3 p-3"
              style={{ background: cfg.bg, border: `1px solid ${cfg.border}` }}
            >
              <div className="d-flex align-items-start gap-2">
                <i
                  className={`${cfg.icon} fs-5 mt-0`}
                  style={{ color: cfg.color, flexShrink: 0 }}
                />
                <div>
                  <div
                    className="fw-semibold mb-1"
                    style={{ fontSize: "0.82rem", color: cfg.color }}
                  >
                    {alert.title}
                  </div>
                  <div
                    className="text-muted"
                    style={{ fontSize: "0.77rem", lineHeight: 1.5 }}
                  >
                    {alert.message}
                  </div>
                  {alert.metric && (
                    <div
                      className="mt-1 d-flex gap-2"
                      style={{ fontSize: "0.72rem" }}
                    >
                      <span style={{ color: "#e5e7eb" }}>
                        {alert.metric}:{" "}
                        <span style={{ color: cfg.color }}>
                          {alert.current}
                        </span>
                        {" / threshold: "}
                        <span style={{ color: "#cdd5e0" }}>
                          {alert.threshold}
                        </span>
                      </span>
                    </div>
                  )}
                  <div
                    className="mt-1"
                    style={{ fontSize: "0.7rem", color: "#e5e7eb" }}
                  >
                    {alert.timestamp}
                  </div>
                </div>
              </div>
            </div>
          );
        })
      )}
    </Card.Body>
  </Card>
);

export default AlertsPanel;
