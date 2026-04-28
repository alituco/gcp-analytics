/**
 * CateringFlowDiagram — Robinhood-style animated revenue flow
 *
 * Shows the complete path of catering money:
 *   Customer → EzCater → (fees withheld) → OLO (matched orders) → PlumPOS → 🏦 Bank
 *
 * OLO/PlumPOS nodes use only matched-order totals so the numbers reconcile
 * with EzCater without the 88% sync gap confusing the picture.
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

// Animated dot with cubic-ease motion and a glow
const FlowDot: React.FC<{
  pathId: string;
  delay: number;
  color: string;
  size?: number;
  dur?: number;
}> = ({ pathId, delay, color, size = 4.5, dur = 3.2 }) => (
  <circle r={size} fill={color} filter="url(#dotGlow)">
    <animateMotion
      dur={`${dur}s`}
      repeatCount="indefinite"
      begin={`${delay}s`}
      calcMode="spline"
      keyTimes="0;1"
      keySplines="0.42 0 0.58 1"
    >
      <mpath href={`#${pathId}`} />
    </animateMotion>
    {/* Fade in/out at path ends */}
    <animate
      attributeName="opacity"
      values="0;1;1;0"
      keyTimes="0;0.08;0.92;1"
      dur={`${dur}s`}
      begin={`${delay}s`}
      repeatCount="indefinite"
    />
  </circle>
);

// Node rect with consistent styling
const Node: React.FC<{
  x: number;
  y: number;
  w: number;
  h: number;
  stroke: string;
  glow?: string;
}> = ({ x, y, w, h, stroke, glow }) => (
  <>
    {glow && (
      <rect
        x={x - 1}
        y={y - 1}
        width={w + 2}
        height={h + 2}
        rx={11}
        fill="none"
        stroke={glow}
        strokeWidth={3}
        opacity={0.18}
        filter="url(#nodeGlow)"
      />
    )}
    <rect
      x={x}
      y={y}
      width={w}
      height={h}
      rx={10}
      fill="#16161c"
      stroke={stroke}
      strokeWidth={1.2}
    />
  </>
);

const CateringFlowDiagram: React.FC<Props> = ({ flow }) => {
  const ezcaterTake = useMemo(
    () => flow.ezcater_food_total - flow.ezcater_caterer_total_due,
    [flow],
  );

  // How many of the matched OLO orders synced (for the subtitle only)
  const syncedPct =
    flow.ezcater_order_count > 0
      ? Math.round((flow.matched_order_count / flow.ezcater_order_count) * 100)
      : 0;

  // ── Layout constants ──────────────────────────────────────────────────────
  // viewBox: 0 0 1100 370
  // 5 nodes across the top row, fees box below EzCater
  const NW = 136; // node width
  const NH = 134; // node height
  const NY = 58; // node top y
  const CY = NY + NH / 2; // node vertical center ≈ 125

  const nodes = {
    customer: { x: 0 },
    ezcater: { x: 200 },
    olo: { x: 430 },
    plum: { x: 650 },
    bank: { x: 868 },
  };

  // Arrow paths (left-edge → right-edge of next node, at center height)
  const paths = {
    custToEz: `M ${NW} ${CY} C ${NW + 30} ${CY} ${nodes.ezcater.x - 30} ${CY} ${nodes.ezcater.x} ${CY}`,
    ezToOlo: `M ${nodes.ezcater.x + NW} ${CY} C ${nodes.ezcater.x + NW + 30} ${CY} ${nodes.olo.x - 30} ${CY} ${nodes.olo.x} ${CY}`,
    oloToPlum: `M ${nodes.olo.x + NW} ${CY} C ${nodes.olo.x + NW + 30} ${CY} ${nodes.plum.x - 30} ${CY} ${nodes.plum.x} ${CY}`,
    plumToBank: `M ${nodes.plum.x + NW} ${CY} C ${nodes.plum.x + NW + 30} ${CY} ${nodes.bank.x - 30} ${CY} ${nodes.bank.x} ${CY}`,
    ezToFees: `M ${nodes.ezcater.x + NW / 2} ${NY + NH} C ${nodes.ezcater.x + NW / 2} ${NY + NH + 30} ${nodes.ezcater.x + NW / 2} ${270} ${nodes.ezcater.x + NW / 2} ${270}`,
  };

  const cx = (nodeX: number) => nodeX + NW / 2; // horizontal center of a node

  const flowCSS = `
    .flow-path { animation: flowDash 1.8s linear infinite; }
    .flow-path-slow { animation: flowDash 2.5s linear infinite; }
    .flow-path-red { animation: flowDash 2.0s linear infinite; }
    @keyframes flowDash {
      from { stroke-dashoffset: 24; }
      to   { stroke-dashoffset: 0; }
    }
  `;

  return (
    <Card
      className="custom-card"
      style={{ border: "1px solid rgba(255,255,255,0.06)" }}
    >
      <Card.Header>
        <Card.Title
          as="h6"
          className="mb-0 fw-semibold"
          style={{ color: "#e8eaf0" }}
        >
          <i className="ri-flow-chart me-2 text-warning" />
          Revenue Flow — EzCater → OLO → PlumPOS → Bank
        </Card.Title>
        <div
          className="d-flex flex-wrap gap-4 mt-2"
          style={{ fontSize: "0.76rem" }}
        >
          <span style={{ color: "#6b7280" }}>
            Customer pays{" "}
            <span style={{ color: "#e8eaf0", fontWeight: 600 }}>
              {fmt(flow.ezcater_food_total)}
            </span>
          </span>
          <span style={{ color: "#6b7280" }}>→</span>
          <span style={{ color: "#6b7280" }}>
            EzCater keeps{" "}
            <span style={{ color: "#f87171", fontWeight: 600 }}>
              {fmt(ezcaterTake)}
            </span>{" "}
            ({pct(ezcaterTake, flow.ezcater_food_total)})
          </span>
          <span style={{ color: "#6b7280" }}>→</span>
          <span style={{ color: "#6b7280" }}>
            Restaurant receives{" "}
            <span style={{ color: "#34d399", fontWeight: 600 }}>
              {fmt(flow.ezcater_caterer_total_due)}
            </span>
          </span>
          <span
            className="ms-auto"
            style={{ color: "#6b7280", fontSize: "0.7rem" }}
          >
            {flow.matched_order_count}/{flow.ezcater_order_count} orders synced
            to OLO ({syncedPct}%) — unsynced orders excluded from OLO/POS
            numbers
          </span>
        </div>
      </Card.Header>

      <Card.Body className="p-3">
        <svg
          viewBox="0 0 1060 370"
          style={{ width: "100%", maxHeight: 370 }}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* ── Defs ─────────────────────────────────────────────────────── */}
          <defs>
            <style>{flowCSS}</style>

            {/* Dot glow */}
            <filter id="dotGlow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur
                in="SourceGraphic"
                stdDeviation="2.8"
                result="blur"
              />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* Node glow */}
            <filter id="nodeGlow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="4" />
            </filter>

            {/* Gradient fills for paths */}
            <linearGradient id="gradBlue" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#6366f1" stopOpacity="0.6" />
              <stop offset="100%" stopColor="#818cf8" stopOpacity="0.9" />
            </linearGradient>
            <linearGradient id="gradGreen" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.6" />
              <stop offset="100%" stopColor="#34d399" stopOpacity="0.9" />
            </linearGradient>
            <linearGradient id="gradGold" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.9" />
            </linearGradient>

            {/* Arrow markers */}
            <marker
              id="arrBlue"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#818cf8" />
            </marker>
            <marker
              id="arrGreen"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#34d399" />
            </marker>
            <marker
              id="arrGold"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#fbbf24" />
            </marker>
            <marker
              id="arrRed"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L7,3 z" fill="#f87171" />
            </marker>
          </defs>

          {/* ── Flow paths ───────────────────────────────────────────────── */}
          <path
            id="custToEz"
            d={paths.custToEz}
            fill="none"
            stroke="url(#gradBlue)"
            strokeWidth={2}
            strokeDasharray="8 5"
            className="flow-path"
            markerEnd="url(#arrBlue)"
          />
          <path
            id="ezToOlo"
            d={paths.ezToOlo}
            fill="none"
            stroke="url(#gradBlue)"
            strokeWidth={2}
            strokeDasharray="8 5"
            className="flow-path"
            markerEnd="url(#arrBlue)"
          />
          <path
            id="oloToPlum"
            d={paths.oloToPlum}
            fill="none"
            stroke="url(#gradGreen)"
            strokeWidth={2}
            strokeDasharray="8 5"
            className="flow-path"
            markerEnd="url(#arrGreen)"
          />
          <path
            id="plumToBank"
            d={paths.plumToBank}
            fill="none"
            stroke="url(#gradGold)"
            strokeWidth={2}
            strokeDasharray="8 5"
            className="flow-path-slow"
            markerEnd="url(#arrGold)"
          />
          <path
            id="ezToFees"
            d={paths.ezToFees}
            fill="none"
            stroke="#ef4444"
            strokeWidth={1.5}
            strokeDasharray="5 4"
            strokeOpacity={0.6}
            className="flow-path-red"
            markerEnd="url(#arrRed)"
          />

          {/* ── Animated dots ────────────────────────────────────────────── */}
          {/* Customer → EzCater */}
          <FlowDot pathId="custToEz" delay={0} color="#818cf8" />
          <FlowDot pathId="custToEz" delay={1.1} color="#818cf8" />
          <FlowDot pathId="custToEz" delay={2.2} color="#818cf8" />
          {/* EzCater → OLO */}
          <FlowDot pathId="ezToOlo" delay={0.4} color="#818cf8" />
          <FlowDot pathId="ezToOlo" delay={1.5} color="#818cf8" />
          <FlowDot pathId="ezToOlo" delay={2.6} color="#818cf8" />
          {/* OLO → PlumPOS */}
          <FlowDot pathId="oloToPlum" delay={0.8} color="#34d399" />
          <FlowDot pathId="oloToPlum" delay={1.9} color="#34d399" />
          {/* PlumPOS → Bank */}
          <FlowDot
            pathId="plumToBank"
            delay={0.2}
            color="#fbbf24"
            size={5}
            dur={3.6}
          />
          <FlowDot
            pathId="plumToBank"
            delay={2.0}
            color="#fbbf24"
            size={5}
            dur={3.6}
          />
          {/* EzCater → Fees */}
          <FlowDot
            pathId="ezToFees"
            delay={0.6}
            color="#f87171"
            size={3}
            dur={2.2}
          />
          <FlowDot
            pathId="ezToFees"
            delay={1.7}
            color="#f87171"
            size={3}
            dur={2.2}
          />

          {/* ── NODE: Customer ───────────────────────────────────────────── */}
          <Node x={nodes.customer.x} y={NY} w={NW} h={NH} stroke="#6366f1" />
          <text
            x={cx(nodes.customer.x)}
            y={NY + 22}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={10.5}
            fontWeight="600"
            letterSpacing="0.5"
          >
            CUSTOMER
          </text>
          <text
            x={cx(nodes.customer.x)}
            y={NY + 46}
            textAnchor="middle"
            fill="#e8eaf0"
            fontSize={15}
            fontWeight="700"
          >
            {fmt(flow.ezcater_food_total)}
          </text>
          <text
            x={cx(nodes.customer.x)}
            y={NY + 62}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            food revenue
          </text>
          <line
            x1={nodes.customer.x + 14}
            y1={NY + 74}
            x2={nodes.customer.x + NW - 14}
            y2={NY + 74}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={cx(nodes.customer.x)}
            y={NY + 89}
            textAnchor="middle"
            fill="#9ca3af"
            fontSize={9}
          >
            {flow.ezcater_order_count} orders
          </text>
          <text
            x={cx(nodes.customer.x)}
            y={NY + 103}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8}
          >
            via EzCater
          </text>

          {/* ── NODE: EzCater ────────────────────────────────────────────── */}
          <Node
            x={nodes.ezcater.x}
            y={NY}
            w={NW}
            h={NH}
            stroke="#6366f1"
            glow="#6366f1"
          />
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 22}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={10.5}
            fontWeight="600"
            letterSpacing="0.5"
          >
            EZCATER
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 46}
            textAnchor="middle"
            fill="#e8eaf0"
            fontSize={15}
            fontWeight="700"
          >
            {fmt(flow.ezcater_food_total)}
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 61}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            gross collected
          </text>
          <line
            x1={nodes.ezcater.x + 14}
            y1={NY + 72}
            x2={nodes.ezcater.x + NW - 14}
            y2={NY + 72}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 87}
            textAnchor="middle"
            fill="#f87171"
            fontSize={9.5}
          >
            − {fmt(ezcaterTake)} fees
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 101}
            textAnchor="middle"
            fill="#f87171"
            fontSize={8.5}
          >
            ({pct(ezcaterTake, flow.ezcater_food_total)} of food)
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={NY + 118}
            textAnchor="middle"
            fill="#34d399"
            fontSize={9.5}
            fontWeight="600"
          >
            = {fmt(flow.ezcater_caterer_total_due)} payout
          </text>

          {/* ── NODE: OLO ─────────────────────────────────────────────────── */}
          <Node x={nodes.olo.x} y={NY} w={NW} h={NH} stroke="#8b5cf6" />
          <text
            x={cx(nodes.olo.x)}
            y={NY + 22}
            textAnchor="middle"
            fill="#a78bfa"
            fontSize={10.5}
            fontWeight="600"
            letterSpacing="0.5"
          >
            OLO
          </text>
          <text
            x={cx(nodes.olo.x)}
            y={NY + 46}
            textAnchor="middle"
            fill="#e8eaf0"
            fontSize={15}
            fontWeight="700"
          >
            {fmt(flow.matched_olo_total)}
          </text>
          <text
            x={cx(nodes.olo.x)}
            y={NY + 61}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            order total (synced)
          </text>
          <line
            x1={nodes.olo.x + 14}
            y1={NY + 73}
            x2={nodes.olo.x + NW - 14}
            y2={NY + 73}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={cx(nodes.olo.x)}
            y={NY + 88}
            textAnchor="middle"
            fill="#9ca3af"
            fontSize={9}
          >
            {flow.matched_olo_order_count} matched orders
          </text>
          <text
            x={cx(nodes.olo.x)}
            y={NY + 103}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            {fmt(flow.matched_olo_delivery_fee)} delivery ·{" "}
            {fmt(flow.matched_olo_tip)} tips
          </text>

          {/* ── NODE: PlumPOS ─────────────────────────────────────────────── */}
          <Node x={nodes.plum.x} y={NY} w={NW} h={NH} stroke="#10b981" />
          <text
            x={cx(nodes.plum.x)}
            y={NY + 22}
            textAnchor="middle"
            fill="#34d399"
            fontSize={10.5}
            fontWeight="600"
            letterSpacing="0.5"
          >
            PLUMPOS
          </text>
          <text
            x={cx(nodes.plum.x)}
            y={NY + 46}
            textAnchor="middle"
            fill="#e8eaf0"
            fontSize={15}
            fontWeight="700"
          >
            {fmt(flow.matched_olo_subtotal)}
          </text>
          <text
            x={cx(nodes.plum.x)}
            y={NY + 61}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            subtotal settled
          </text>
          <line
            x1={nodes.plum.x + 14}
            y1={NY + 73}
            x2={nodes.plum.x + NW - 14}
            y2={NY + 73}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={cx(nodes.plum.x)}
            y={NY + 88}
            textAnchor="middle"
            fill="#9ca3af"
            fontSize={9}
          >
            {fmt(flow.matched_olo_tax)} tax collected
          </text>
          <text
            x={cx(nodes.plum.x)}
            y={NY + 103}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            {fmt(flow.matched_olo_tip)} tips
          </text>

          {/* ── NODE: Bank ───────────────────────────────────────────────── */}
          <Node
            x={nodes.bank.x}
            y={NY}
            w={NW}
            h={NH}
            stroke="#fbbf24"
            glow="#fbbf24"
          />
          {/* subtle gold inner fill */}
          <rect
            x={nodes.bank.x + 1}
            y={NY + 1}
            width={NW - 2}
            height={NH - 2}
            rx={9}
            fill="rgba(251,191,36,0.04)"
          />
          <text
            x={cx(nodes.bank.x)}
            y={NY + 20}
            textAnchor="middle"
            fill="#fbbf24"
            fontSize={18}
          >
            🏦
          </text>
          <text
            x={cx(nodes.bank.x)}
            y={NY + 38}
            textAnchor="middle"
            fill="#fbbf24"
            fontSize={10.5}
            fontWeight="600"
            letterSpacing="0.5"
          >
            BANK
          </text>
          <text
            x={cx(nodes.bank.x)}
            y={NY + 60}
            textAnchor="middle"
            fill="#e8eaf0"
            fontSize={15}
            fontWeight="700"
          >
            {fmt(flow.ezcater_caterer_total_due)}
          </text>
          <text
            x={cx(nodes.bank.x)}
            y={NY + 76}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8.5}
          >
            net deposit
          </text>
          <line
            x1={nodes.bank.x + 14}
            y1={NY + 87}
            x2={nodes.bank.x + NW - 14}
            y2={NY + 87}
            stroke="rgba(255,255,255,0.06)"
          />
          <text
            x={cx(nodes.bank.x)}
            y={NY + 102}
            textAnchor="middle"
            fill="#34d399"
            fontSize={8.5}
          >
            {pct(flow.ezcater_caterer_total_due, flow.ezcater_food_total)} of
            food rev
          </text>
          <text
            x={cx(nodes.bank.x)}
            y={NY + 116}
            textAnchor="middle"
            fill="#6b7280"
            fontSize={8}
          >
            after all EzCater fees
          </text>

          {/* ── Edge labels ──────────────────────────────────────────────── */}
          <text
            x={(NW + nodes.ezcater.x) / 2}
            y={CY - 10}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={8}
          >
            order placed
          </text>
          <text
            x={(nodes.ezcater.x + NW + nodes.olo.x) / 2}
            y={CY - 10}
            textAnchor="middle"
            fill="#818cf8"
            fontSize={8}
          >
            routed
          </text>
          <text
            x={(nodes.olo.x + NW + nodes.plum.x) / 2}
            y={CY - 10}
            textAnchor="middle"
            fill="#34d399"
            fontSize={8}
          >
            settled
          </text>
          <text
            x={(nodes.plum.x + NW + nodes.bank.x) / 2}
            y={CY - 10}
            textAnchor="middle"
            fill="#fbbf24"
            fontSize={8}
          >
            deposited
          </text>

          {/* ── EzCater Fees Box ─────────────────────────────────────────── */}
          <rect
            x={nodes.ezcater.x - 10}
            y={270}
            width={NW + 20}
            height={85}
            rx={8}
            fill="#1a0d0d"
            stroke="#ef4444"
            strokeWidth={1}
            strokeDasharray="5 3"
            strokeOpacity={0.6}
          />
          <text
            x={cx(nodes.ezcater.x)}
            y={287}
            textAnchor="middle"
            fill="#f87171"
            fontSize={9.5}
            fontWeight="700"
          >
            EzCater Fees
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={304}
            textAnchor="middle"
            fill="#9ca3af"
            fontSize={8.5}
          >
            Commission {pct(flow.ezcater_commission, flow.ezcater_food_total)} ·
            Delivery {pct(flow.ezcater_delivery_fee, flow.ezcater_food_total)}
          </text>
          <text
            x={cx(nodes.ezcater.x)}
            y={319}
            textAnchor="middle"
            fill="#9ca3af"
            fontSize={8.5}
          >
            Txn {pct(flow.ezcater_payment_txn_fee, flow.ezcater_food_total)} ·
            Rewards {pct(flow.ezcater_rewards, flow.ezcater_food_total)}
          </text>
          <line
            x1={nodes.ezcater.x}
            y1={327}
            x2={nodes.ezcater.x + NW}
            y2={327}
            stroke="rgba(239,68,68,0.15)"
          />
          <text
            x={cx(nodes.ezcater.x)}
            y={342}
            textAnchor="middle"
            fill="#f87171"
            fontSize={10}
            fontWeight="600"
          >
            Total {fmt(ezcaterTake)} (
            {pct(ezcaterTake, flow.ezcater_food_total)})
          </text>

          <text
            x={cx(nodes.ezcater.x) + 4}
            y={260}
            textAnchor="middle"
            fill="#ef4444"
            fontSize={8}
            opacity={0.7}
          >
            fees withheld
          </text>
        </svg>
      </Card.Body>
    </Card>
  );
};

export default CateringFlowDiagram;
