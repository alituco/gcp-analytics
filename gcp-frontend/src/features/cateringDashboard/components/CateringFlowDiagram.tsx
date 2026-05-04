"use client";
import React, { useEffect, useRef, useState } from "react";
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

// ── Animated pipeline connector ───────────────────────────────────────────────
interface PipeProps {
  color: string;
  delay?: number;
}

const PipeConnector: React.FC<PipeProps> = ({ color, delay = 0 }) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      alignSelf: "center",
      flexShrink: 0,
      gap: 0,
      padding: "0 1px",
    }}
  >
    {/* Tube body */}
    <div
      style={{
        width: 40,
        height: 10,
        background: `${color}18`,
        border: `1px solid ${color}30`,
        borderRight: "none",
        borderRadius: "5px 0 0 5px",
        overflow: "hidden",
        position: "relative",
      }}
    >
      {/* Traveling glow blob */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "55%",
          height: "100%",
          background: `linear-gradient(90deg, transparent 0%, ${color}dd 50%, transparent 100%)`,
          animation: `pipePulse 1.5s linear infinite`,
          animationDelay: `${delay}s`,
        }}
      />
    </div>
    {/* Arrowhead triangle */}
    <div
      style={{
        width: 0,
        height: 0,
        borderTop: "8px solid transparent",
        borderBottom: "8px solid transparent",
        borderLeft: `11px solid ${color}55`,
      }}
    />

    <style>{`
      @keyframes pipePulse {
        0%   { transform: translateX(-100%); }
        100% { transform: translateX(200%); }
      }
    `}</style>
  </div>
);

// ── Flow node card ────────────────────────────────────────────────────────────
interface NodeProps {
  accentColor: string;
  title: string;
  mainValue: string;
  subValue?: string;
  details?: { label: string; value: string; color?: string }[];
  highlight?: boolean;
  animDelay?: number;
}

const FlowNode: React.FC<NodeProps> = ({
  accentColor,
  title,
  mainValue,
  subValue,
  details,
  highlight,
  animDelay = 0,
}) => {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setVisible(true), animDelay);
    return () => clearTimeout(t);
  }, [animDelay]);

  return (
    <div
      style={{
        background: highlight ? `${accentColor}0d` : "#0e0e13",
        border: `1px solid ${accentColor}35`,
        borderTop: `3px solid ${accentColor}`,
        borderRadius: 8,
        padding: "11px 13px",
        minWidth: 128,
        flex: "1 1 0",
        opacity: visible ? 1 : 0,
        transform: visible ? "translateY(0)" : "translateY(8px)",
        transition: "opacity 0.45s ease, transform 0.45s ease",
        position: "relative",
        overflow: "hidden",
        boxShadow: highlight
          ? `0 0 0 1px ${accentColor}25, 0 6px 24px ${accentColor}18`
          : "none",
      }}
    >
      {/* Shimmer sweep on highlight nodes */}
      {highlight && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: `linear-gradient(105deg, transparent 35%, ${accentColor}14 50%, transparent 65%)`,
            animation: "shimmer 3s ease-in-out infinite",
            pointerEvents: "none",
          }}
        />
      )}

      {/* Accent glow bar at top */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: 3,
          background: `linear-gradient(90deg, ${accentColor}00, ${accentColor}, ${accentColor}00)`,
          animation: `glowSlide 2.5s ease-in-out infinite`,
          animationDelay: `${(animDelay ?? 0) / 1000}s`,
        }}
      />

      <div
        style={{
          fontSize: "0.59rem",
          textTransform: "uppercase" as const,
          letterSpacing: "0.09em",
          fontWeight: 700,
          color: accentColor,
          marginBottom: 5,
          whiteSpace: "nowrap",
        }}
      >
        {title}
      </div>
      <div
        style={{
          fontSize: "1.1rem",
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
            fontSize: "0.61rem",
            color: "#9ca3af",
            marginBottom: details ? 7 : 0,
          }}
        >
          {subValue}
        </div>
      )}
      {details && details.length > 0 && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.05)",
            paddingTop: 5,
            marginTop: 3,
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
                  fontSize: "0.61rem",
                  color: "#9ca3af",
                  whiteSpace: "nowrap",
                }}
              >
                {label}
              </span>
              <span
                style={{
                  fontSize: "0.61rem",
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

      <style>{`
        @keyframes shimmer {
          0%   { transform: translateX(-100%); }
          60%  { transform: translateX(100%); }
          100% { transform: translateX(100%); }
        }
        @keyframes glowSlide {
          0%   { opacity: 0.4; }
          50%  { opacity: 1; }
          100% { opacity: 0.4; }
        }
      `}</style>
    </div>
  );
};

// ── Main component ────────────────────────────────────────────────────────────
const CateringFlowDiagram: React.FC<Props> = ({ flow }) => {
  const ezcaterTake = flow.ezcater_food_total - flow.ezcater_caterer_total_due;
  const websiteNet = flow.website_total - flow.website_tax;
  const bankTotal = flow.ezcater_caterer_total_due + websiteNet;
  const plumTotal = flow.matched_olo_subtotal + flow.website_subtotal;
  const oloTotal = flow.matched_olo_total + flow.website_total;
  const syncedPct =
    flow.ezcater_order_count > 0
      ? Math.round((flow.matched_order_count / flow.ezcater_order_count) * 100)
      : 0;

  // Key for re-triggering entry animations when flow data changes
  const animKey = useRef(0);
  animKey.current += 1;

  return (
    <div
      style={{
        background: "#09090c",
        border: "1px solid rgba(255,255,255,0.06)",
        borderRadius: 10,
        padding: "14px 16px",
      }}
    >
      {/* Header */}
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
              color: "#9ca3af",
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
          <span style={{ fontSize: "0.67rem", color: "#9ca3af" }}>
            EzCater take:{" "}
            <span style={{ color: "#f87171", fontWeight: 600 }}>
              −{fmt(ezcaterTake)} ({pct(ezcaterTake, flow.ezcater_food_total)})
            </span>
          </span>
          <span style={{ fontSize: "0.67rem", color: "#9ca3af" }}>
            {syncedPct}% OLO sync
          </span>
        </div>
      </div>

      {/* Flow row */}
      <div
        key={animKey.current}
        style={{
          display: "flex",
          gap: 0,
          alignItems: "stretch",
          overflowX: "auto",
          paddingBottom: 2,
        }}
      >
        {/* ── Sources: EzCater + Website stacked ─────────────────────────── */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            flex: "1 1 0",
            minWidth: 128,
            opacity: 0,
            animation: "nodeFadeIn 0.45s ease forwards",
            animationDelay: "0ms",
          }}
        >
          {/* EzCater */}
          <div
            style={{
              background: "#0e0e13",
              border: "1px solid #6366f135",
              borderTop: "3px solid #6366f1",
              borderRadius: 8,
              padding: "10px 12px",
              flex: 1,
              position: "relative",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: 3,
                background:
                  "linear-gradient(90deg, #6366f100, #6366f1, #6366f100)",
                animation: "glowSlide 2.5s ease-in-out infinite",
              }}
            />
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
            <div style={{ fontSize: "0.6rem", color: "#9ca3af" }}>
              {flow.ezcater_order_count} orders
            </div>
          </div>

          {/* Website */}
          <div
            style={{
              background: "#0e0e13",
              border: "1px solid #0ea5e935",
              borderTop: "3px solid #0ea5e9",
              borderRadius: 8,
              padding: "10px 12px",
              flex: 1,
              position: "relative",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: 3,
                background:
                  "linear-gradient(90deg, #0ea5e900, #0ea5e9, #0ea5e900)",
                animation: "glowSlide 2.5s ease-in-out infinite",
                animationDelay: "1.2s",
              }}
            />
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
            <div style={{ fontSize: "0.6rem", color: "#9ca3af" }}>
              {flow.website_order_count} orders
            </div>
          </div>
        </div>

        <PipeConnector color="#6366f1" delay={0.1} />

        {/* ── EzCater Fees ─────────────────────────────────────────────── */}
        <FlowNode
          accentColor="#ef4444"
          title="EzCater Fees"
          mainValue={`−${fmt(ezcaterTake)}`}
          subValue={`${pct(ezcaterTake, flow.ezcater_food_total)} of food`}
          animDelay={120}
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

        <PipeConnector color="#ef4444" delay={0.4} />

        {/* ── OLO ──────────────────────────────────────────────────────── */}
        <FlowNode
          accentColor="#8b5cf6"
          title="OLO"
          mainValue={fmt(oloTotal)}
          subValue={`${flow.matched_olo_order_count + flow.website_order_count} orders`}
          animDelay={240}
          details={[
            {
              label: "EzCater synced",
              value: `${flow.matched_olo_order_count}`,
            },
            { label: "Web direct", value: `${flow.website_order_count}` },
          ]}
        />

        <PipeConnector color="#8b5cf6" delay={0.7} />

        {/* ── PlumPOS ──────────────────────────────────────────────────── */}
        <FlowNode
          accentColor="#10b981"
          title="PlumPOS"
          mainValue={fmt(plumTotal)}
          subValue="subtotal settled"
          animDelay={360}
          details={[
            {
              label: "EzCater matched",
              value: fmt(flow.matched_olo_subtotal),
            },
            { label: "Website direct", value: fmt(flow.website_subtotal) },
            {
              label: "Tax collected",
              value: fmt(flow.matched_olo_tax + flow.website_tax),
            },
          ]}
        />

        <PipeConnector color="#10b981" delay={1.0} />

        {/* ── Bank ─────────────────────────────────────────────────────── */}
        <FlowNode
          accentColor="#fbbf24"
          title="🏦 Bank"
          mainValue={fmt(bankTotal)}
          subValue={`${pct(bankTotal, flow.ezcater_food_total + flow.website_total)} of total`}
          animDelay={480}
          highlight
          details={[
            {
              label: "EzCater net due",
              value: fmt(flow.ezcater_caterer_total_due),
              color: "#34d399",
            },
            { label: "Website net", value: fmt(websiteNet), color: "#34d399" },
          ]}
        />
      </div>

      <style>{`
        @keyframes nodeFadeIn {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  );
};

export default CateringFlowDiagram;
