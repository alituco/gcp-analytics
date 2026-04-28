import React, { useState } from "react";
import { Card, Form, Badge } from "react-bootstrap";
import type { CateringCustomer, CustomerTag, CustomerCategory } from "../types";

interface Props {
  customers: CateringCustomer[];
}

const tagConfig: Record<
  CustomerTag,
  { label: string; emoji: string; color: string; bg: string }
> = {
  at_risk: {
    label: "At Risk",
    emoji: "🔴",
    color: "#ef4444",
    bg: "rgba(239,68,68,0.1)",
  },
  slowing_down: {
    label: "Slowing",
    emoji: "🟡",
    color: "#f59e0b",
    bg: "rgba(245,158,11,0.1)",
  },
  high_growth: {
    label: "Growing",
    emoji: "🟢",
    color: "#10b981",
    bg: "rgba(16,185,129,0.1)",
  },
  high_value: {
    label: "High Value",
    emoji: "🔵",
    color: "#3b82f6",
    bg: "rgba(59,130,246,0.1)",
  },
  new_customer: {
    label: "New",
    emoji: "🟣",
    color: "#8b5cf6",
    bg: "rgba(139,92,246,0.1)",
  },
};

const categoryColor: Record<CustomerCategory, string> = {
  first_time: "#3b82f6",
  occasional: "#f59e0b",
  repeat: "#10b981",
  vip: "#8b5cf6",
  churn_risk: "#ef4444",
  dormant: "#6b7280",
};

const categoryLabel: Record<CustomerCategory, string> = {
  first_time: "First-Time",
  occasional: "Occasional",
  repeat: "Repeat",
  vip: "VIP",
  churn_risk: "Churn Risk",
  dormant: "Dormant",
};

type SortKey =
  | "ltv"
  | "totalOrders"
  | "daysSinceLastOrder"
  | "churnScore"
  | "avgOrderValue";

const CustomerLifecycleTable: React.FC<Props> = ({ customers }) => {
  const [sortKey, setSortKey] = useState<SortKey>("ltv");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const sorted = [...customers].sort((a, b) => {
    const dir = sortDir === "desc" ? -1 : 1;
    return dir * (a[sortKey] - b[sortKey]);
  });

  const handleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k)
      return (
        <i
          className="ri-arrow-up-down-line ms-1"
          style={{ color: "#6b7280", fontSize: "0.65rem" }}
        />
      );
    return sortDir === "desc" ? (
      <i
        className="ri-arrow-down-s-fill ms-1"
        style={{ color: "#6366f1", fontSize: "0.65rem" }}
      />
    ) : (
      <i
        className="ri-arrow-up-s-fill ms-1"
        style={{ color: "#6366f1", fontSize: "0.65rem" }}
      />
    );
  };

  return (
    <Card
      className="custom-card"
      style={{ border: "1px solid rgba(255,255,255,0.06)" }}
    >
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-contacts-book-2-line me-2 text-primary" />
          Customer Lifecycle
          <Badge
            bg="secondary"
            className="ms-2"
            style={{ fontSize: "0.68rem" }}
          >
            {customers.length}
          </Badge>
        </Card.Title>
      </Card.Header>
      <Card.Body className="p-0" style={{ overflowY: "auto", maxHeight: 380 }}>
        <table className="table table-sm mb-0" style={{ fontSize: "0.74rem" }}>
          <thead
            style={{
              position: "sticky",
              top: 0,
              background: "#1e1e22",
              zIndex: 1,
            }}
          >
            <tr
              style={{
                color: "#6b7280",
                borderColor: "rgba(255,255,255,0.06)",
              }}
            >
              <th className="fw-normal ps-3 border-0 py-2">Customer</th>
              <th className="fw-normal border-0 py-2">Category</th>
              <th
                className="fw-normal border-0 py-2 text-end"
                style={{ cursor: "pointer" }}
                onClick={() => handleSort("ltv")}
              >
                LTV <SortIcon k="ltv" />
              </th>
              <th
                className="fw-normal border-0 py-2 text-end"
                style={{ cursor: "pointer" }}
                onClick={() => handleSort("totalOrders")}
              >
                Orders <SortIcon k="totalOrders" />
              </th>
              <th
                className="fw-normal border-0 py-2 text-end"
                style={{ cursor: "pointer" }}
                onClick={() => handleSort("avgOrderValue")}
              >
                AOV <SortIcon k="avgOrderValue" />
              </th>
              <th
                className="fw-normal border-0 py-2 text-end"
                style={{ cursor: "pointer" }}
                onClick={() => handleSort("daysSinceLastOrder")}
              >
                Last Order <SortIcon k="daysSinceLastOrder" />
              </th>
              <th
                className="fw-normal border-0 py-2 text-end"
                style={{ cursor: "pointer" }}
                onClick={() => handleSort("churnScore")}
              >
                Churn% <SortIcon k="churnScore" />
              </th>
              <th className="fw-normal border-0 py-2">Tags</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((c) => (
              <tr key={c.id} style={{ borderColor: "rgba(255,255,255,0.04)" }}>
                <td className="ps-3 py-2 border-0">
                  <div style={{ color: "#e8eaf0", fontWeight: 500 }}>
                    {c.name}
                  </div>
                  {c.type === "corporate" && c.companyName ? (
                    <div
                      style={{
                        fontSize: "0.68rem",
                        color: "#6366f1",
                        marginTop: 1,
                      }}
                    >
                      🏢 {c.companyName}
                    </div>
                  ) : (
                    <div style={{ color: "#6b7280", fontSize: "0.68rem" }}>
                      {c.type === "corporate"
                        ? "🏢 Corporate"
                        : "👤 Individual"}
                    </div>
                  )}
                </td>
                <td className="py-2 border-0">
                  <span
                    style={{
                      fontSize: "0.68rem",
                      padding: "2px 7px",
                      borderRadius: 4,
                      background: `${categoryColor[c.category]}20`,
                      color: categoryColor[c.category],
                      whiteSpace: "nowrap",
                    }}
                  >
                    {categoryLabel[c.category]}
                  </span>
                </td>
                <td
                  className="text-end py-2 border-0"
                  style={{ color: "#e8eaf0" }}
                >
                  ${c.ltv.toLocaleString()}
                </td>
                <td
                  className="text-end py-2 border-0"
                  style={{ color: "#6b7280" }}
                >
                  {c.totalOrders}
                </td>
                <td
                  className="text-end py-2 border-0"
                  style={{ color: "#10b981" }}
                >
                  ${c.avgOrderValue.toLocaleString()}
                </td>
                <td className="text-end py-2 border-0">
                  <span
                    style={{
                      color:
                        c.daysSinceLastOrder >= 90
                          ? "#ef4444"
                          : c.daysSinceLastOrder >= 45
                            ? "#f59e0b"
                            : "#e8eaf0",
                    }}
                  >
                    {c.daysSinceLastOrder}d ago
                  </span>
                </td>
                <td className="text-end py-2 border-0">
                  <span
                    style={{
                      fontWeight: 600,
                      color:
                        c.churnScore >= 70
                          ? "#ef4444"
                          : c.churnScore >= 40
                            ? "#f59e0b"
                            : "#10b981",
                    }}
                  >
                    {c.churnScore}%
                  </span>
                </td>
                <td className="py-2 border-0">
                  <div className="d-flex flex-wrap gap-1">
                    {c.tags.map((tag) => (
                      <span
                        key={tag}
                        title={tagConfig[tag].label}
                        style={{
                          fontSize: "0.72rem",
                          padding: "1px 6px",
                          borderRadius: 4,
                          background: tagConfig[tag].bg,
                          color: tagConfig[tag].color,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {tagConfig[tag].emoji} {tagConfig[tag].label}
                      </span>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card.Body>
    </Card>
  );
};

export default CustomerLifecycleTable;
