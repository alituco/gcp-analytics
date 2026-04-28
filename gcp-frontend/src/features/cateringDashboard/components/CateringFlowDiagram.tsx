import React, { useMemo } from "react";
import type { BackendFlowTotals } from "../api/cateringApi";

interface Props {
  flow: BackendFlowTotals;
}

const fmt = (n: number) =>
  n >= 1_000_000
    ? `$${(n / 1_000_000).toFixed(2)}M`
    : n >= 1_000
      ? `$${(n / 1_000).toFixed(1)}K`
      : `$${n.toFixed(0)}`;

const pct = (num: number, denom: number) =>
  denom > 0 ? `${((num / denom) * 100).toFixed(1)}%` : "—";

// ── Arrow between nodes ───────────────────────────────────────────────────────
const Arrow: React.FC = () => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      alignSelf: "center",
      flexShrink: 0,
      padding: "0 4px",
    }}
  >
    <svg width="28" height="16" viewBox="0 0 28 16">
      <line
        x1="0"
        y1="8"
        x2="20"
        y2="8"
        stroke="rgba(255,255,255,0.15)"
        strokeWidth="1.5"
      />
      <polyline
        points="14,3 21,8 14,13"
        fill="none"
        stroke="rgba(255,255,255,0.15)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);

// ── Node card ─────────────────────────────────────────────────────────────────
interface NodeProps {
  accentColor: string;
  title: string;
  mainValue: string;
  subValue?: string;
  details?: { label: string; value: string; color?: string }[];
  highlight?: boolean;
}

const FlowNode: React.FC<NodeProps> = ({
  accentColor,
  title,
  mainValue,
  subValue,
  details,
  highlight,
}) => (
  <div
    style={{
      background: highlight ? `${accentColor}08` : "#0e0e13",
      border: `1px solid ${accentColor}30`,
      borderTop: `2px solid ${accentColor}`,
      borderRadius: 8,
      padding: "12px 14px",
      minWidth: 130,
      flex: "1 1 0",
    }}
  >
    <div
      style={{
        fontSize: "0.6rem",
        textTransform: "uppercase" as const,
        letterSpacing: "0.09em",
        fontWeight: 700,
        color: accentColor,
        marginBottom: 6,
        whiteSpace: "nowrap",
      }}
    >
      {title}
    </div>
    <div
      style={{
        fontSize: "1.15rem",
        fontWeight: 700,
        color: highlight ? accentColor : "#e8eaf0",
        lineHeight: 1,
        marginBottom: 2,
      }}
    >
      {mainValue}
    </div>
    {subValue && (
      <div
        style={{
          fontSize: "0.62rem",
          color: "#6b7280",
          marginBottom: details ? 8 : 0,
        }}
      >
        {subValue}
      </div>
    )}
    {details && details.length > 0 && (
      <div
        style={{
          borderTop: "1px solid rgba(255,255,255,0.05)",
          paddingTop: 6,
          marginTop: 4,
        }}
      >
        {details.map(({ label, value, color }) => (
          <div
            key={label}
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 6,
              marginBottom: 2,
            }}
          >
            <span
              style={{
                fontSize: "0.62rem",
                color: "#6b7280",
                whiteSpace: "nowrap",
              }}
            >
              {label}
            </span>
            <span
              style={{
                fontSize: "0.62rem",
                color: color ?? "#9ca3af",
                fontWeight: 500,
                whiteSpace: "nowrap",
              }}
            >
              {value}
            </span>
          </div>
        ))}
      </div>
    )}
  </div>
);

// ── Component ─────────────────────────────────────────────────────────────────
const CateringFlowDiagram: React.FC<Props> = ({ flow }) => {
  const ezcaterTake = useMemo(
    () => flow.ezcater_food_total - flow.ezcater_caterer_total_due,
    [flow],
  );
  const websiteNet = flow.website_total - flow.website_tax;
  const bankTotal = flow.ezcater_caterer_total_due + websiteNet;
  const plumTotal = flow.matched_olo_subtotal + flow.website_subtotal;
  const oloTotal = flow.matched_olo_total + flow.website_total;
  const syncedPct =
    flow.ezcater_order_count > 0
      ? Math.round((flow.matched_order_count / flow.ezcater_order_count) * 100)
      : 0;

  return (
    <div
      style={{
        background: "#09090c",
        border: "1px solid rgba(255,255,255,0.06)",
        borderRadius: 10,
        padding: "14px 16px",
      }}
    >
      {/* ── Header strip ───────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          marginBottom: 12,
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span
            style={{
              fontSize: "0.62rem",
              textTransform: "uppercase",
              letterSpacing: "0.1em",
              color: "#6b7280",
              fontWeight: 600,
            }}
          >
            Revenue Flow
          </span>
          <span style={{ fontSize: "0.67rem", color: "#4b5563" }}>
            {flow.ezcater_order_count} EzCater · {flow.website_order_count} Web
            direct
          </span>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "baseline" }}>
          <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>
            EzCater take:{" "}
            <span style={{ color: "#f87171", fontWeight: 600 }}>
              −{fmt(ezcaterTake)} ({pct(ezcaterTake, flow.ezcater_food_total)})
            </span>
          </span>
          <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>
            {syncedPct}% OLO sync
          </span>
        </div>
      </div>

      {/* ── Flow row ───────────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          gap: 0,
          alignItems: "stretch",
          overflowX: "auto",
        }}
      >
        {/* Sources: EzCater + Website stacked */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            flex: "1 1 0",
            minWidth: 130,
          }}
        >
          {/* EzCater source */}
          <div
            style={{
              background: "#0e0e13",
              border: "1px solid #6366f130",
              borderTop: "2px solid #6366f1",
              borderRadius: 8,
              padding: "10px 12px",
              flex: 1,
            }}
          >
            <div
              style={{
                fontSize: "0.59rem",
                textTransform: "uppercase",
                letterSpacing: "0.09em",
                fontWeight: 700,
                color: "#818cf8",
                marginBottom: 4,
              }}
            >
              EzCater
            </div>
            <div
              style={{
                fontSize: "1.05rem",
                fontWeight: 700,
                color: "#e8eaf0",
                lineHeight: 1,
                marginBottom: 2,
              }}
            >
              {fmt(flow.ezcater_food_total)}
            </div>
            <div style={{ fontSize: "0.6rem", color: "#6b7280" }}>
              {flow.ezcater_order_count} orders
            </div>
          </div>
          {/* Website source */}
          <div
            style={{
              background: "#0e0e13",
              border: "1px solid #0ea5e930",
              borderTop: "2px solid #0ea5e9",
              borderRadius: 8,
              padding: "10px 12px",
              flex: 1,
            }}
          >
            <div
              style={{
                fontSize: "0.59rem",
                textTransform: "uppercase",
                letterSpacing: "0.09em",
                fontWeight: 700,
                color: "#38bdf8",
                marginBottom: 4,
              }}
            >
              Rusty Website
            </div>
            <div
              style={{
                fontSize: "1.05rem",
                fontWeight: 700,
                color: "#e8eaf0",
                lineHeight: 1,
                marginBottom: 2,
              }}
            >
              {fmt(flow.website_total)}
            </div>
            <div style={{ fontSize: "0.6rem", color: "#6b7280" }}>
              {flow.website_order_count} orders
            </div>
          </div>
        </div>

        <Arrow />

        {/* EzCater fees node */}
        <FlowNode
          accentColor="#ef4444"
          title="EzCater Fees"
          mainValue={`−${fmt(ezcaterTake)}`}
          subValue={`${pct(ezcaterTake, flow.ezcater_food_total)} of food`}
          details={[
            {
              label: "Commission",
              value: `−${fmt(flow.ezcater_commission)}`,
              color: "#f87171",
            },
            {
              label: "Delivery",
              value: `−${fmt(flow.ezcater_delivery_fee)}`,
              color: "#f87171",
            },
            {
              label: "Txn fee",
              value: `−${fmt(flow.ezcater_payment_txn_fee)}`,
              color: "#f87171",
            },
            {
              label: "Other",
              value: `−${fmt(flow.ezcater_misc_fees + flow.ezcater_marketplace_fees_tax + flow.ezcater_rewards)}`,
              color: "#f87171",
            },
          ]}
        />

        <Arrow />

        {/* OLO */}
        <FlowNode
          accentColor="#8b5cf6"
          title="OLO"
          mainValue={fmt(oloTotal)}
          subValue={`${flow.matched_olo_order_count + flow.website_order_count} orders`}
          details={[
            {
              label: "EzCater synced",
              value: `${flow.matched_olo_order_count}`,
            },
            { label: "Web direct", value: `${flow.website_order_count}` },
          ]}
        />

        <Arrow />

        {/* PlumPOS — combined EzCater + website subtotals */}
        <FlowNode
          accentColor="#10b981"
          title="PlumPOS"
          mainValue={fmt(plumTotal)}
          subValue="subtotal settled"
          details={[
            { label: "EzCater matched", value: fmt(flow.matched_olo_subtotal) },
            { label: "Website direct", value: fmt(flow.website_subtotal) },
            {
              label: "Tax collected",
              value: fmt(flow.matched_olo_tax + flow.website_tax),
            },
          ]}
        />

        <Arrow />

        {/* Bank */}
        <FlowNode
          accentColor="#fbbf24"
          title="🏦 Bank"
          mainValue={fmt(bankTotal)}
          subValue={`${pct(bankTotal, flow.ezcater_food_total + flow.website_total)} of total`}
          details={[
            {
              label: "EzCater net due",
              value: fmt(flow.ezcater_caterer_total_due),
              color: "#34d399",
            },
            { label: "Website net", value: fmt(websiteNet), color: "#34d399" },
          ]}
          highlight
        />
      </div>
    </div>
  );
};

export default CateringFlowDiagram;
