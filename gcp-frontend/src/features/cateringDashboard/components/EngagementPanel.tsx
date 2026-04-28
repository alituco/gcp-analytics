import React, { useState } from "react";
import { Card, Badge, Button } from "react-bootstrap";
import type { EngagementOpportunity } from "../types";

interface Props {
  opportunities: EngagementOpportunity[];
}

const priorityConfig = {
  high: { color: "#ef4444", bg: "rgba(239,68,68,0.1)", label: "High" },
  medium: { color: "#f59e0b", bg: "rgba(245,158,11,0.1)", label: "Medium" },
  low: { color: "#6e829f", bg: "rgba(110,130,159,0.1)", label: "Low" },
};

const EngagementPanel: React.FC<Props> = ({ opportunities }) => {
  const [copied, setCopied] = useState(false);

  const handleExport = () => {
    const rows = [
      [
        "Customer",
        "Reason",
        "Days Since Order",
        "LTV",
        "Churn Score",
        "Action",
        "Email",
        "Phone",
      ].join(","),
      ...opportunities.map((o) =>
        [
          `"${o.customerName}"`,
          `"${o.reason}"`,
          o.daysSinceOrder,
          o.ltv,
          `${o.churnScore}%`,
          `"${o.suggestedAction}"`,
          o.email ?? "",
          o.phone ?? "",
        ].join(","),
      ),
    ].join("\n");

    const blob = new Blob([rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "catering_outreach_list.csv";
    a.click();
    URL.revokeObjectURL(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Card
      className="custom-card"
      style={{ border: "1px solid rgba(255,255,255,0.06)" }}
    >
      <Card.Header className="d-flex align-items-center justify-content-between">
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-megaphone-line me-2 text-danger" />
          Engagement Opportunities
          <Badge
            bg="danger"
            className="ms-2"
            style={{ fontSize: "0.68rem", verticalAlign: "middle" }}
          >
            {opportunities.filter((o) => o.priority === "high").length} High
          </Badge>
        </Card.Title>
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={handleExport}
          style={{ fontSize: "0.72rem", padding: "3px 10px" }}
        >
          <i
            className={`me-1 ${copied ? "ri-check-line" : "ri-download-2-line"}`}
          />
          {copied ? "Exported!" : "Export CSV"}
        </Button>
      </Card.Header>
      <Card.Body
        className="p-3 d-flex flex-column gap-2"
        style={{ overflowY: "auto", maxHeight: 420 }}
      >
        {opportunities.map((opp) => {
          const pcfg = priorityConfig[opp.priority];
          return (
            <div
              key={opp.customerId}
              className="rounded-3 p-3"
              style={{
                background: pcfg.bg,
                border: `1px solid ${pcfg.color}30`,
              }}
            >
              <div className="d-flex justify-content-between align-items-start gap-2">
                <div>
                  <div className="d-flex align-items-center gap-2 mb-1">
                    <span
                      style={{
                        fontSize: "0.82rem",
                        color: "#cdd5e0",
                        fontWeight: 600,
                      }}
                    >
                      {opp.customerName}
                    </span>
                    <span
                      style={{
                        fontSize: "0.67rem",
                        padding: "1px 6px",
                        borderRadius: 4,
                        background: pcfg.bg,
                        color: pcfg.color,
                        border: `1px solid ${pcfg.color}50`,
                      }}
                    >
                      {pcfg.label} Priority
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: "0.75rem",
                      color: "#ef4444",
                      marginBottom: 4,
                    }}
                  >
                    ⚠ {opp.reason}
                  </div>
                  <div
                    style={{
                      fontSize: "0.72rem",
                      color: "#6e829f",
                      marginBottom: 6,
                    }}
                  >
                    💡 {opp.suggestedAction}
                  </div>
                  <div className="d-flex gap-3" style={{ fontSize: "0.7rem" }}>
                    <span style={{ color: "#6e829f" }}>
                      LTV:{" "}
                      <span style={{ color: "#cdd5e0" }}>
                        ${opp.ltv.toLocaleString()}
                      </span>
                    </span>
                    <span style={{ color: "#6e829f" }}>
                      Last:{" "}
                      <span
                        style={{
                          color:
                            opp.daysSinceOrder >= 90 ? "#ef4444" : "#f59e0b",
                        }}
                      >
                        {opp.daysSinceOrder}d ago
                      </span>
                    </span>
                    <span style={{ color: "#6e829f" }}>
                      Churn:{" "}
                      <span
                        style={{
                          color:
                            opp.churnScore >= 70
                              ? "#ef4444"
                              : opp.churnScore >= 40
                                ? "#f59e0b"
                                : "#10b981",
                        }}
                      >
                        {opp.churnScore}%
                      </span>
                    </span>
                  </div>
                </div>
                <div
                  className="d-flex flex-column align-items-end gap-1"
                  style={{ flexShrink: 0 }}
                >
                  {opp.email && (
                    <span style={{ fontSize: "0.68rem", color: "#6e829f" }}>
                      <i className="ri-mail-line me-1" />
                      {opp.email}
                    </span>
                  )}
                  {opp.phone && (
                    <span style={{ fontSize: "0.68rem", color: "#6e829f" }}>
                      <i className="ri-phone-line me-1" />
                      {opp.phone}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </Card.Body>
    </Card>
  );
};

export default EngagementPanel;
