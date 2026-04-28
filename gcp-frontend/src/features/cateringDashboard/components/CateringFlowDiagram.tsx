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

// ── Shared card style ─────────────────────────────────────────────────────────
const card = (accent: string): React.CSSProperties => ({
  background: "#0e0e13",
  border: `1px solid ${accent}30`,
  borderRadius: 10,
  padding: "16px 18px",
  position: "relative",
  overflow: "hidden",
});

const accentBar = (color: string): React.CSSProperties => ({
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  height: 2,
  background: color,
  borderRadius: "10px 10px 0 0",
});

const label: React.CSSProperties = {
  fontSize: "0.63rem",
  textTransform: "uppercase" as const,
  letterSpacing: "0.09em",
  fontWeight: 600,
  marginBottom: 8,
};

const bigNum: React.CSSProperties = {
  fontSize: "1.45rem",
  fontWeight: 700,
  lineHeight: 1,
  color: "#e8eaf0",
  marginBottom: 2,
};

const subText: React.CSSProperties = {
  fontSize: "0.67rem",
  color: "#6b7280",
};

const row: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "baseline",
  marginBottom: 4,
};

const divider: React.CSSProperties = {
  borderTop: "1px solid rgba(255,255,255,0.05)",
  margin: "10px 0",
};

// Simple downward connector
const ArrowDown: React.FC<{ color?: string }> = ({ color = "rgba(255,255,255,0.12)" }) => (
  <div style={{ display: "flex", justifyContent: "center", padding: "4px 0" }}>
    <svg width="24" height="20" viewBox="0 0 24 20">
      <line x1="12" y1="0" x2="12" y2="14" stroke={color} strokeWidth="1.5" />
      <polyline points="6,10 12,16 18,10" fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  </div>
);

// Converging connector: two columns → one
const ConvergeArrow: React.FC = () => (
  <div style={{ padding: "2px 0 2px" }}>
    <svg width="100%" height="36" viewBox="0 0 600 36" preserveAspectRatio="none">
      {/* Left arm from center of left card */}
      <path d="M 150 0 L 150 16 Q 150 28 300 28" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="1.5" />
      {/* Right arm from center of right card */}
      <path d="M 450 0 L 450 16 Q 450 28 300 28" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="1.5" />
      {/* Drop to OLO */}
      <line x1="300" y1="28" x2="300" y2="36" stroke="rgba(255,255,255,0.1)" strokeWidth="1.5" />
    </svg>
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
  const totalOloOrders = flow.matched_olo_order_count + flow.website_order_count;

  const syncedPct =
    flow.ezcater_order_count > 0
      ? Math.round((flow.matched_order_count / flow.ezcater_order_count) * 100)
      : 0;

  return (
    <div
      style={{
        background: "#09090c",
        border: "1px solid rgba(255,255,255,0.06)",
        borderRadius: 12,
        padding: "20px 20px 16px",
      }}
    >
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          marginBottom: 20,
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <div
            style={{
              fontSize: "0.63rem",
              textTransform: "uppercase",
              letterSpacing: "0.1em",
              color: "#6b7280",
              fontWeight: 600,
            }}
          >
            Revenue Flow
          </div>
          <div style={{ color: "#e8eaf0", fontWeight: 600, fontSize: "0.9rem", marginTop: 3 }}>
            EzCater + Direct Web → OLO → PlumPOS → Bank
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: "0.63rem", color: "#6b7280", marginBottom: 2 }}>
            {flow.ezcater_order_count + flow.website_order_count} total orders
          </div>
          <div style={{ fontSize: "1.5rem", fontWeight: 700, color: "#34d399", lineHeight: 1 }}>
            {fmt(bankTotal)}
          </div>
          <div style={{ fontSize: "0.63rem", color: "#6b7280", marginTop: 2 }}>
            net to bank
          </div>
        </div>
      </div>

      {/* ── Row 1: Two source channels ─────────────────────────────────────── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {/* EzCater */}
        <div style={card("rgba(99,102,241,1)")}>
          <div style={accentBar("#6366f1")} />
          <div style={{ ...label, color: "#818cf8" }}>EzCater Platform</div>
          <div style={bigNum}>{fmt(flow.ezcater_food_total)}</div>
          <div style={subText}>{flow.ezcater_order_count} orders · gross food rev</div>
          <div style={divider} />
          {[
            { label: "Commission", val: flow.ezcater_commission },
            { label: "Delivery fee", val: flow.ezcater_delivery_fee },
            { label: "Payment txn", val: flow.ezcater_payment_txn_fee },
            {
              label: "Misc / mktplace",
              val:
                flow.ezcater_misc_fees +
                flow.ezcater_marketplace_fees_tax +
                flow.ezcater_rewards,
            },
          ].map(({ label: lbl, val }) => (
            <div key={lbl} style={row}>
              <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>{lbl}</span>
              <span style={{ fontSize: "0.67rem", color: "#f87171" }}>
                −{fmt(val)}
              </span>
            </div>
          ))}
          <div style={{ ...divider, marginTop: 6 }} />
          <div style={row}>
            <span style={{ fontSize: "0.72rem", color: "#9ca3af", fontWeight: 500 }}>
              Net due to Rusty
            </span>
            <span style={{ fontSize: "0.76rem", color: "#34d399", fontWeight: 700 }}>
              {fmt(flow.ezcater_caterer_total_due)}
            </span>
          </div>
          <div style={{ fontSize: "0.63rem", color: "#6b7280", textAlign: "right" }}>
            {pct(flow.ezcater_caterer_total_due, flow.ezcater_food_total)} of food rev
          </div>
        </div>

        {/* Rusty Website */}
        <div style={card("rgba(14,165,233,1)")}>
          <div style={accentBar("#0ea5e9")} />
          <div style={{ ...label, color: "#38bdf8" }}>Rusty Website</div>
          <div style={bigNum}>{fmt(flow.website_total)}</div>
          <div style={subText}>{flow.website_order_count} orders · direct OLO</div>
          <div style={divider} />
          <div style={row}>
            <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>Subtotal</span>
            <span style={{ fontSize: "0.67rem", color: "#9ca3af" }}>
              {fmt(flow.website_subtotal)}
            </span>
          </div>
          <div style={row}>
            <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>Tax collected</span>
            <span style={{ fontSize: "0.67rem", color: "#f87171" }}>
              −{fmt(flow.website_tax)}
            </span>
          </div>
          <div style={row}>
            <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>Tips</span>
            <span style={{ fontSize: "0.67rem", color: "#9ca3af" }}>
              +{fmt(flow.website_tip)}
            </span>
          </div>
          <div style={row}>
            <span style={{ fontSize: "0.67rem", color: "#6b7280" }}>Delivery fee</span>
            <span style={{ fontSize: "0.67rem", color: "#9ca3af" }}>
              +{fmt(flow.website_delivery_fee)}
            </span>
          </div>
          <div style={{ ...divider, marginTop: 6 }} />
          <div style={row}>
            <span style={{ fontSize: "0.72rem", color: "#9ca3af", fontWeight: 500 }}>
              Net to bank
            </span>
            <span style={{ fontSize: "0.76rem", color: "#34d399", fontWeight: 700 }}>
              {fmt(websiteNet)}
            </span>
          </div>
          <div style={{ fontSize: "0.63rem", color: "#6b7280", textAlign: "right" }}>
            excl. tax remitted to govt
          </div>
        </div>
      </div>

      {/* ── Converge → OLO ─────────────────────────────────────────────────── */}
      <ConvergeArrow />

      {/* ── Row 2: OLO ─────────────────────────────────────────────────────── */}
      <div style={{ ...card("rgba(139,92,246,1)"), marginBottom: 0 }}>
        <div style={accentBar("#8b5cf6")} />
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div>
            <div style={{ ...label, color: "#a78bfa" }}>OLO Platform</div>
            <div style={bigNum}>{fmt(flow.matched_olo_total + flow.website_total)}</div>
            <div style={subText}>{totalOloOrders} total orders routed through OLO</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div
              style={{
                display: "inline-flex",
                gap: 12,
                background: "rgba(139,92,246,0.07)",
                border: "1px solid rgba(139,92,246,0.15)",
                borderRadius: 8,
                padding: "8px 14px",
              }}
            >
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: "0.92rem", fontWeight: 700, color: "#e8eaf0" }}>
                  {flow.matched_olo_order_count}
                </div>
                <div style={{ fontSize: "0.62rem", color: "#6b7280" }}>EzCater synced</div>
                <div style={{ fontSize: "0.6rem", color: "#a78bfa" }}>{syncedPct}% sync rate</div>
              </div>
              <div style={{ width: 1, background: "rgba(255,255,255,0.06)" }} />
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: "0.92rem", fontWeight: 700, color: "#e8eaf0" }}>
                  {flow.website_order_count}
                </div>
                <div style={{ fontSize: "0.62rem", color: "#6b7280" }}>Web direct</div>
                <div style={{ fontSize: "0.6rem", color: "#38bdf8" }}>via rustytaco.com</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ArrowDown />

      {/* ── Row 3: PlumPOS ─────────────────────────────────────────────────── */}
      <div style={card("rgba(16,185,129,1)")}>
        <div style={accentBar("#10b981")} />
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div>
            <div style={{ ...label, color: "#34d399" }}>PlumPOS</div>
            <div style={bigNum}>{fmt(flow.matched_olo_subtotal)}</div>
            <div style={subText}>EzCater subtotal settled in POS</div>
          </div>
          <div
            style={{
              display: "flex",
              gap: 16,
              fontSize: "0.72rem",
              color: "#9ca3af",
              textAlign: "right",
            }}
          >
            <div>
              <div style={{ color: "#e8eaf0", fontWeight: 600 }}>
                {fmt(flow.matched_olo_tax)}
              </div>
              <div style={{ fontSize: "0.62rem", color: "#6b7280" }}>tax collected</div>
            </div>
            <div>
              <div style={{ color: "#e8eaf0", fontWeight: 600 }}>
                {fmt(flow.matched_olo_tip)}
              </div>
              <div style={{ fontSize: "0.62rem", color: "#6b7280" }}>tips</div>
            </div>
            <div>
              <div style={{ color: "#e8eaf0", fontWeight: 600 }}>
                {fmt(flow.matched_olo_delivery_fee)}
              </div>
              <div style={{ fontSize: "0.62rem", color: "#6b7280" }}>delivery</div>
            </div>
          </div>
        </div>
      </div>

      <ArrowDown color="rgba(251,191,36,0.35)" />

      {/* ── Row 4: Bank ────────────────────────────────────────────────────── */}
      <div
        style={{
          ...card("rgba(251,191,36,1)"),
          background: "rgba(251,191,36,0.03)",
        }}
      >
        <div style={accentBar("#fbbf24")} />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div>
            <div style={{ ...label, color: "#fbbf24" }}>🏦 Bank</div>
            <div
              style={{
                fontSize: "1.9rem",
                fontWeight: 700,
                color: "#fbbf24",
                lineHeight: 1,
              }}
            >
              {fmt(bankTotal)}
            </div>
            <div style={{ fontSize: "0.67rem", color: "#9ca3af", marginTop: 4 }}>
              {pct(bankTotal, flow.ezcater_food_total + flow.website_total)} of total processed
            </div>
          </div>
          <div
            style={{
              background: "rgba(251,191,36,0.06)",
              border: "1px solid rgba(251,191,36,0.15)",
              borderRadius: 8,
              padding: "10px 16px",
              fontSize: "0.72rem",
              minWidth: 200,
            }}
          >
            <div style={row}>
              <span style={{ color: "#6b7280" }}>EzCater net due</span>
              <span style={{ color: "#34d399", fontWeight: 600 }}>
                +{fmt(flow.ezcater_caterer_total_due)}
              </span>
            </div>
            <div style={row}>
              <span style={{ color: "#6b7280" }}>Website net (excl. tax)</span>
              <span style={{ color: "#34d399", fontWeight: 600 }}>
                +{fmt(websiteNet)}
              </span>
            </div>
            <div style={{ ...divider, margin: "6px 0" }} />
            <div style={row}>
              <span style={{ color: "#9ca3af", fontWeight: 500 }}>Total deposit</span>
              <span style={{ color: "#fbbf24", fontWeight: 700 }}>
                {fmt(bankTotal)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CateringFlowDiagram;
