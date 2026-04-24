/**
 * CateringFlowDiagram — redesigned
 * Clean animated Sankey showing EzCater order flow → fees withheld → net payout to stores
 * Numbers: food_total is what customers paid. caterer_total_due is what stores receive.
 * The difference (food_total − caterer_total_due) is the total EzCater take.
 */
import React, { useMemo } from "react";
import { Card } from "react-bootstrap";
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

// Animated dot travelling along an SVG path
const FlowDot: React.FC<{
  pathId: string;
  delay: number;
  color: string;
  size?: number;
}> = ({ pathId, delay, color, size = 4 }) => (
  <circle r={size} fill={color} opacity={0.9}>
    <animateMotion
      dur="2.8s"
      repeatCount="indefinite"
      begin={`${delay}s`}
      calcMode="linear"
    >
      <mpath href={`#${pathId}`} />
    </animateMotion>
  </circle>
);

const CateringFlowDiagram: React.FC<Props> = ({ flow }) => {
  // EzCater take = what customer paid − what restaurant received
  const ezcaterTake = useMemo(
    () => flow.ezcater_food_total - flow.ezcater_caterer_total_due,
    [flow],
  );

  const matchRate =
    flow.ezcater_order_count > 0
      ? (flow.matched_order_count / flow.ezcater_order_count) * 100
      : 0;

  // Layout — 5 nodes across a 800×340 viewBox
  // [Customer] → [EzCater] → [OLO/Router] → [PlumPOS]
  //                    ↓
  //              [Fees Withheld]

  const PATHS = {
    custToEz: "M 130 120 C 175 120 175 120 220 120",
    ezToOlo: "M 380 120 C 420 120 420 120 460 120",
    oloToPlum: "M 610 120 C 650 120 650 120 690 120",
    ezToFees: "M 300 190 C 300 240 300 250 300 270",
  };

  const nodeStyle = {
    rx: 10,
    fill: "#1a1a24",
    strokeWidth: 1.5,
  };

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-flow-chart me-2 text-warning" />
          Revenue Flow — EzCater → OLO → PlumPOS
        </Card.Title>
      </Card.Header>
      <Card.Body className="p-3">
        {/* Summary strip */}
        <div
          className="d-flex flex-wrap gap-4 mb-3"
          style={{ fontSize: "0.78rem" }}
        >
          <span style={{ color: "#6e829f" }}>
            Customer pays{" "}
            <span style={{ color: "#cdd5e0", fontWeight: 600 }}>
              {fmt(flow.ezcater_food_total)}
            </span>
          </span>
          <span style={{ color: "#6e829f" }}>→</span>
          <span style={{ color: "#6e829f" }}>
            EzCater keeps{" "}
            <span style={{ color: "#ef4444", fontWeight: 600 }}>
              {fmt(ezcaterTake)}
            </span>{" "}
            ({pct(ezcaterTake, flow.ezcater_food_total)})
          </span>
          <span style={{ color: "#6e829f" }}>→</span>
          <span style={{ color: "#6e829f" }}>
            Stores receive{" "}
            <span style={{ color: "#10b981", fontWeight: 600 }}>
              {fmt(flow.ezcater_caterer_total_due)}
            </span>
          </span>
          <span className="ms-auto" style={{ color: "#6e829f" }}>
            OLO orders:{" "}
            <span style={{ color: "#a78bfa", fontWeight: 600 }}>
              {flow.olo_order_count}
            </span>{" "}
            · Cross-ref match:{" "}
            <span
              style={{
                fontWeight: 600,
                color: matchRate >= 80 ? "#10b981" : "#f59e0b",
              }}
            >
              {matchRate.toFixed(0)}%
            </span>
          </span>
        </div>

        <svg
          viewBox="0 0 820 360"
          style={{ width: "100%", maxHeight: 360 }}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <marker
              id="arrowBlue"
              markerWidth="7"
              markerHeight="7"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#6366f1" />
            </marker>
            <marker
              id="arrowGreen"
              markerWidth="7"
              markerHeight="7"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#10b981" />
            </marker>
            <marker
              id="arrowRed"
              markerWidth="7"
              markerHeight="7"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#ef4444" />
            </marker>
          </defs>

          {/* ── Paths ──────────────────────────────────────────────────── */}
          <path
            id="custToEz"
            d={PATHS.custToEz}
            fill="none"
            stroke="#6366f1"
            strokeWidth={2.5}
            strokeDasharray="6 4"
            markerEnd="url(#arrowBlue)"
          />
          <path
            id="ezToOlo"
            d={PATHS.ezToOlo}
            fill="none"
            stroke="#6366f1"
            strokeWidth={2.5}
            strokeDasharray="6 4"
            markerEnd="url(#arrowBlue)"
          />
          <path
            id="oloToPlum"
            d={PATHS.oloToPlum}
            fill="none"
            stroke="#10b981"
            strokeWidth={2.5}
            strokeDasharray="6 4"
            markerEnd="url(#arrowGreen)"
          />
          <path
            id="ezToFees"
            d={PATHS.ezToFees}
            fill="none"
            stroke="#ef4444"
            strokeWidth={1.5}
            strokeDasharray="4 4"
            markerEnd="url(#arrowRed)"
          />

          {/* ── Animated dots ───────────────────────────────────────────── */}
          <FlowDot pathId="custToEz" delay={0} color="#818cf8" />
          <FlowDot pathId="custToEz" delay={0.9} color="#818cf8" />
          <FlowDot pathId="custToEz" delay={1.8} color="#818cf8" />
          <FlowDot pathId="ezToOlo" delay={0.3} color="#818cf8" />
          <FlowDot pathId="ezToOlo" delay={1.2} color="#818cf8" />
          <FlowDot pathId="ezToOlo" delay={2.1} color="#818cf8" />
          <FlowDot pathId="oloToPlum" delay={0.6} color="#34d399" />
          <FlowDot pathId="oloToPlum" delay={1.5} color="#34d399" />
          <FlowDot pathId="oloToPlum" delay={2.4} color="#34d399" />
          <FlowDot pathId="ezToFees" delay={0.5} color="#f87171" size={3} />
          <FlowDot pathId="ezToFees" delay={1.9} color="#f87171" size={3} />

          {/* ── NODE: Customer ──────────────────────────────────────────── */}
          <rect
            x={0}
            y={70}
            width={130}
            height={100}
            {...nodeStyle}
            stroke="#6366f1"
          />
          <text
            x={65}
            y={94}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={11}
            fontWeight="bold"
          >
            Customer
          </text>
          <text
            x={65}
            y={114}
            textAnchor="middle"
            fill="#cdd5e0"
            fontSize={14}
            fontWeight="bold"
          >
            {fmt(flow.ezcater_food_total)}
          </text>
          <text x={65} y={130} textAnchor="middle" fill="#6e829f" fontSize={9}>
            food revenue
          </text>
          <line
            x1={12}
            y1={138}
            x2={118}
            y2={138}
            stroke="rgba(255,255,255,0.06)"
          />
          <text x={65} y={153} textAnchor="middle" fill="#6e829f" fontSize={9}>
            {flow.ezcater_order_count} EzCater orders
          </text>

          {/* ── NODE: EzCater ───────────────────────────────────────────── */}
          <rect
            x={220}
            y={70}
            width={160}
            height={120}
            {...nodeStyle}
            stroke="#6366f1"
          />
          <text
            x={300}
            y={94}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={11}
            fontWeight="bold"
          >
            EzCater
          </text>
          <text
            x={300}
            y={115}
            textAnchor="middle"
            fill="#cdd5e0"
            fontSize={14}
            fontWeight="bold"
          >
            {fmt(flow.ezcater_food_total)}
          </text>
          <text x={300} y={131} textAnchor="middle" fill="#6e829f" fontSize={9}>
            gross received
          </text>
          <line
            x1={232}
            y1={139}
            x2={368}
            y2={139}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={300}
            y={154}
            textAnchor="middle"
            fill="#f87171"
            fontSize={10}
          >
            − {fmt(ezcaterTake)} fees (
            {pct(ezcaterTake, flow.ezcater_food_total)})
          </text>
          <text
            x={300}
            y={170}
            textAnchor="middle"
            fill="#34d399"
            fontSize={10}
          >
            = {fmt(flow.ezcater_caterer_total_due)} payout
          </text>

          {/* ── NODE: OLO ───────────────────────────────────────────────── */}
          <rect
            x={460}
            y={70}
            width={150}
            height={120}
            {...nodeStyle}
            stroke="#8b5cf6"
          />
          <text
            x={535}
            y={94}
            textAnchor="middle"
            fill="#a78bfa"
            fontSize={11}
            fontWeight="bold"
          >
            OLO
          </text>
          <text
            x={535}
            y={115}
            textAnchor="middle"
            fill="#cdd5e0"
            fontSize={14}
            fontWeight="bold"
          >
            {fmt(flow.olo_total)}
          </text>
          <text x={535} y={131} textAnchor="middle" fill="#6e829f" fontSize={9}>
            order total
          </text>
          <line
            x1={472}
            y1={139}
            x2={598}
            y2={139}
            stroke="rgba(255,255,255,0.06)"
          />
          <text x={535} y={154} textAnchor="middle" fill="#6e829f" fontSize={9}>
            {flow.olo_order_count} orders
          </text>
          <text x={535} y={168} textAnchor="middle" fill="#6e829f" fontSize={9}>
            {fmt(flow.olo_delivery_fee)} delivery · {fmt(flow.olo_tip)} tips
          </text>

          {/* ── NODE: PlumPOS ───────────────────────────────────────────── */}
          <rect
            x={690}
            y={70}
            width={125}
            height={120}
            {...nodeStyle}
            stroke="#10b981"
          />
          <text
            x={752}
            y={94}
            textAnchor="middle"
            fill="#34d399"
            fontSize={11}
            fontWeight="bold"
          >
            PlumPOS
          </text>
          <text
            x={752}
            y={115}
            textAnchor="middle"
            fill="#cdd5e0"
            fontSize={14}
            fontWeight="bold"
          >
            {fmt(flow.olo_subtotal)}
          </text>
          <text x={752} y={131} textAnchor="middle" fill="#6e829f" fontSize={9}>
            subtotal settled
          </text>
          <line
            x1={702}
            y1={139}
            x2={803}
            y2={139}
            stroke="rgba(255,255,255,0.06)"
          />
          <text x={752} y={154} textAnchor="middle" fill="#6e829f" fontSize={9}>
            {fmt(flow.olo_tax)} tax collected
          </text>
          <text
            x={752}
            y={168}
            textAnchor="middle"
            fill={matchRate >= 80 ? "#34d399" : "#f59e0b"}
            fontSize={9}
          >
            {matchRate.toFixed(0)}% cross-ref match
          </text>

          {/* ── NODE: EzCater Fees breakdown ────────────────────────────── */}
          <rect
            x={200}
            y={270}
            width={200}
            height={82}
            rx={8}
            fill="#200e0e"
            stroke="#ef4444"
            strokeWidth={1}
            strokeDasharray="4 2"
          />
          <text
            x={300}
            y={288}
            textAnchor="middle"
            fill="#f87171"
            fontSize={10}
            fontWeight="bold"
          >
            EzCater Fees
          </text>
          <text x={300} y={305} textAnchor="middle" fill="#6e829f" fontSize={9}>
            Commission {pct(flow.ezcater_commission, flow.ezcater_food_total)}
            {" · "}
            Delivery {pct(flow.ezcater_delivery_fee, flow.ezcater_food_total)}
          </text>
          <text x={300} y={320} textAnchor="middle" fill="#6e829f" fontSize={9}>
            Txn {pct(flow.ezcater_payment_txn_fee, flow.ezcater_food_total)}
            {" · "}
            Rewards {pct(flow.ezcater_rewards, flow.ezcater_food_total)}
          </text>
          <text
            x={300}
            y={338}
            textAnchor="middle"
            fill="#f87171"
            fontSize={11}
            fontWeight="bold"
          >
            Total: {fmt(ezcaterTake)} (
            {pct(ezcaterTake, flow.ezcater_food_total)})
          </text>

          {/* Edge labels */}
          <text x={175} y={112} textAnchor="middle" fill="#6366f1" fontSize={9}>
            order placed
          </text>
          <text x={440} y={112} textAnchor="middle" fill="#6366f1" fontSize={9}>
            routed
          </text>
          <text x={650} y={112} textAnchor="middle" fill="#34d399" fontSize={9}>
            settled
          </text>
          <text x={330} y={228} textAnchor="middle" fill="#ef4444" fontSize={9}>
            fees withheld
          </text>
        </svg>
      </Card.Body>
    </Card>
  );
};

export default CateringFlowDiagram;
