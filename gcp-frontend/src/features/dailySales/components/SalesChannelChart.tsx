import React, { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";
import type { SalesChannelDatum } from "../types";
import {
  ROOT_NODES,
  getChildIds,
  getLeafColor,
  getLabelForRevCenter,
} from "../data/revCenterHierarchy";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface SalesChannelChartProps {
  data?: SalesChannelDatum[];
  title?: string;
  hidePercentagesOnMobileUntilTap?: boolean;
  loading?: boolean;
}

const defaultData: SalesChannelDatum[] = [
  { channel: "Dine-In", value: 55, color: "#10b981" },
  { channel: "Togo", value: 30, color: "#ef4444" },
  { channel: "Catering", value: 15, color: "#1e40af" },
];

/** The root node currently drilled into, or null = top-level view */
type DrillNode = { id: string; label: string } | null;
type ChartSlice = {
  label: string;
  value: number;
  color: string;
  nodeId: string;
  isLeaf: boolean;
  isNoData?: boolean;
};

const NO_DATA_SLICE: ChartSlice = {
  label: "No Data",
  value: 100,
  color: "#6b7280",
  nodeId: "no-data",
  isLeaf: true,
  isNoData: true,
};

export default function SalesChannelChart({
  data = defaultData,
  title = "Sales Channel",
  hidePercentagesOnMobileUntilTap = false,
  loading = false,
}: SalesChannelChartProps) {
  const [isMobile, setIsMobile] = useState(false);
  const [drillNode, setDrillNode] = useState<DrillNode>(null);
  // history stack for back-navigation (stores previously drilled nodes)
  const [history, setHistory] = useState<DrillNode[]>([]);
  // key to force ApexCharts to fully remount on drill (avoids stale series)
  const [chartKey, setChartKey] = useState(0);
  const pendingDrillTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (pendingDrillTimerRef.current !== null) {
        window.clearTimeout(pendingDrillTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = window.matchMedia("(max-width: 767.98px)");
    const update = () => setIsMobile(query.matches);
    update();
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    // legacy
    query.addListener(update);
    return () => query.removeListener(update);
  }, []);

  // Reset drill state when underlying data changes (e.g., store/date filter changes)
  const prevDataRef = useRef(data);
  useEffect(() => {
    if (prevDataRef.current !== data) {
      prevDataRef.current = data;
      if (pendingDrillTimerRef.current !== null) {
        window.clearTimeout(pendingDrillTimerRef.current);
        pendingDrillTimerRef.current = null;
      }
      setDrillNode(null);
      setHistory([]);
      setChartKey((k) => k + 1);
    }
  }, [data]);

  const hidePercentages = hidePercentagesOnMobileUntilTap && isMobile;

  /**
   * Build the slice data for the current view:
   *  - null drillNode → root view: group rev centers into On-Premise / Off-Premise / Catering
   *  - drillNode set   → show individual rev centers for that root group
   */
  const slices = useMemo<ChartSlice[]>(() => {
    if (!drillNode) {
      // Root level — sum by parent group
      return ROOT_NODES.map((node) => {
        const childIds = new Set(node.childIds ?? []);
        const total = data
          .filter((d) => d.revCenterId && childIds.has(d.revCenterId))
          .reduce((s, d) => s + d.value, 0);
        return {
          label: node.label,
          value: Math.round(total * 10) / 10,
          color: node.color,
          nodeId: node.id,
          isLeaf: false,
        };
      }).filter((s) => s.value > 0);
    } else {
      // Drill-down level — show children of drillNode
      const childIds = getChildIds(drillNode.id);
      return childIds
        .map((cid) => {
          const match = data.find((d) => d.revCenterId === cid);
          return {
            label: getLabelForRevCenter(cid),
            value: match ? Math.round(match.value * 10) / 10 : 0,
            color: getLeafColor(cid),
            nodeId: cid,
            isLeaf: true,
          };
        })
        .filter((s) => s.value > 0);
    }
  }, [data, drillNode]);

  const chartSlices = useMemo<ChartSlice[]>(
    () => (slices.length > 0 ? slices : [NO_DATA_SLICE]),
    [slices],
  );

  const totalValue = useMemo(
    () => chartSlices.reduce((s, item) => s + item.value, 0),
    [chartSlices],
  );

  const legendItems = useMemo(
    () =>
      chartSlices.map((item) => ({
        color: item.color,
        label: item.label,
        percent: totalValue > 0 ? (item.value / totalValue) * 100 : 0,
        nodeId: item.nodeId,
        isLeaf: item.isLeaf,
        isNoData: item.isNoData ?? false,
      })),
    [chartSlices, totalValue],
  );

  function drillInto(nodeId: string, label: string) {
    setHistory((h) => [...h, drillNode]);
    setDrillNode({ id: nodeId, label });
    setChartKey((k) => k + 1);
  }

  function scheduleDrillInto(nodeId: string, label: string) {
    if (pendingDrillTimerRef.current !== null) return;
    // Apex continues handling the native click after dataPointSelection runs.
    // Remounting synchronously detaches its SVG target mid-handler.
    pendingDrillTimerRef.current = window.setTimeout(() => {
      pendingDrillTimerRef.current = null;
      drillInto(nodeId, label);
    }, 0);
  }

  function drillBack() {
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setDrillNode(prev ?? null);
    setChartKey((k) => k + 1);
  }

  const chartOptions = useMemo(
    () => ({
      chart: {
        type: "donut",
        background: "transparent",
        fontFamily: "Inter, sans-serif",
        events: {
          dataPointSelection: (_event: any, _chartCtx: any, config: any) => {
            if (loading) return;
            const idx: number = config.dataPointIndex;
            const slice = chartSlices[idx];
            if (!slice) return;
            if (slice.isNoData) return;
            // Leaf nodes have no children — don't drill further
            if (slice.isLeaf) return;
            scheduleDrillInto(slice.nodeId, slice.label);
          },
        },
      },
      colors: chartSlices.map((s) => s.color),
      labels: chartSlices.map((s) => s.label),
      legend: { show: false },
      dataLabels: {
        enabled: !hidePercentages,
        style: { fontSize: "12px", fontWeight: 500 },
        formatter: (val: number) => `${val.toFixed(0)}%`,
      },
      plotOptions: {
        pie: {
          expandOnClick: false,
          startAngle: 0,
          endAngle: 360,
          donut: {
            size: "65%",
            labels: {
              show: true,
              name: { show: true, color: "#6e829f" },
              value: {
                show: !hidePercentages,
                color: "#fff",
                formatter: (val: number) => `${val}%`,
              },
              total: {
                show: !hidePercentages,
                label: "Total",
                color: "#6e829f",
                formatter: () => "100%",
              },
            },
          },
        },
      },
      stroke: {
        width: 3,
        colors: ["#19191c"],
        lineCap: "round",
      },
      tooltip: {
        enabled: !loading,
        theme: "dark",
        y: {
          formatter: (_val: number, ctx: any) => {
            const totals = ctx?.w?.globals?.seriesTotals ?? [];
            const current = totals?.[ctx?.seriesIndex] ?? 0;
            const total = totals.reduce(
              (sum: number, n: number) => sum + (Number.isFinite(n) ? n : 0),
              0,
            );
            const pct = total > 0 ? (current / total) * 100 : 0;
            return `${pct.toFixed(1)}%`;
          },
        },
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chartSlices, hidePercentages, loading],
  );

  const chartSeries = useMemo(
    () => chartSlices.map((s) => s.value),
    [chartSlices],
  );
  const chartHeight = isMobile ? 220 : 250;

  // Breadcrumb segments
  const breadcrumb: { label: string; onClick?: () => void }[] = [
    {
      label: "All Channels",
      onClick: drillNode
        ? () => {
            setHistory([]);
            setDrillNode(null);
            setChartKey((k) => k + 1);
          }
        : undefined,
    },
    ...(drillNode ? [{ label: drillNode.label }] : []),
  ];

  const canDrillBack = history.length > 0 || drillNode !== null;

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
        <Card.Title className="mb-0">{title}</Card.Title>

        {/* Breadcrumb nav */}
        <div
          className="d-flex align-items-center gap-1"
          style={{ fontSize: "0.78rem" }}
        >
          {breadcrumb.map((seg, i) => (
            <React.Fragment key={i}>
              {i > 0 && (
                <span style={{ color: "#4b6080", margin: "0 2px" }}>›</span>
              )}
              {seg.onClick && !loading ? (
                <button
                  onClick={seg.onClick}
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    color: "#8ca2bd",
                    cursor: "pointer",
                    textDecoration: "underline",
                    fontSize: "inherit",
                  }}
                >
                  {seg.label}
                </button>
              ) : (
                <span style={{ color: "#e9eff7", fontWeight: 600 }}>
                  {seg.label}
                </span>
              )}
            </React.Fragment>
          ))}
        </div>
      </Card.Header>

      <Card.Body>
        {/* Hint text */}
        {!loading && !drillNode && slices.some((s) => !s.isLeaf) && (
          <p
            style={{
              fontSize: "0.72rem",
              color: "#4b6080",
              textAlign: "center",
              marginBottom: "0.25rem",
              marginTop: "-0.25rem",
            }}
          >
            Click a slice to drill in
          </p>
        )}

        <div
          className={`sales-channel-chart${loading ? " sales-channel-chart--loading" : ""}`}
          aria-busy={loading}
        >
          <SpkApexcharts
            key={chartKey}
            chartOptions={chartOptions}
            chartSeries={chartSeries}
            type="donut"
            width="100%"
            height={chartHeight}
          />

          {loading && (
            <div className="sales-channel-chart__loader">
              <div className="sales-channel-chart__ring" />
              <span className="sales-channel-chart__loading-text">
                Updating mix
              </span>
            </div>
          )}
        </div>

        {/* Back button */}
        {canDrillBack && !loading && (
          <div style={{ textAlign: "center", marginBottom: "0.4rem" }}>
            <button
              onClick={drillBack}
              style={{
                background: "rgba(139,92,246,0.12)",
                border: "1px solid rgba(139,92,246,0.3)",
                borderRadius: "6px",
                color: "#a78bfa",
                cursor: "pointer",
                fontSize: "0.75rem",
                fontWeight: 600,
                padding: "4px 12px",
              }}
            >
              ← Back
            </button>
          </div>
        )}

        {/* Legend */}
        <div
          className="sales-channel-legend"
          role="list"
          aria-label={`${title} legend`}
        >
          {legendItems.map((item) => (
            <div
              key={item.nodeId}
              className={`sales-channel-legend__item${!item.isLeaf ? " sales-channel-legend__item--drillable" : ""}`}
              role="listitem"
              title={
                item.isLeaf ? item.label : `${item.label} — click to drill in`
              }
              onClick={
                !loading && !item.isLeaf
                  ? () => drillInto(item.nodeId, item.label)
                  : undefined
              }
              style={{ cursor: item.isLeaf || loading ? "default" : "pointer" }}
            >
              <span
                className="sales-channel-legend__dot"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span className="sales-channel-legend__text">{item.label}</span>
              {!isMobile ? (
                <span className="sales-channel-legend__pct">
                  {item.percent.toFixed(0)}%
                  {!item.isLeaf && (
                    <i
                      className="ri-arrow-right-s-line"
                      style={{
                        fontSize: "0.75rem",
                        marginLeft: "2px",
                        opacity: 0.6,
                      }}
                    />
                  )}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </Card.Body>

      <style jsx>{`
        .sales-channel-chart {
          position: relative;
        }

        .sales-channel-chart--loading :global(.apexcharts-series),
        .sales-channel-chart--loading :global(.apexcharts-datalabels) {
          opacity: 0.24;
          transition: opacity 0.18s ease;
        }

        .sales-channel-chart__loader {
          align-items: center;
          display: flex;
          flex-direction: column;
          gap: 0.55rem;
          inset: 0;
          justify-content: center;
          pointer-events: none;
          position: absolute;
          z-index: 2;
        }

        .sales-channel-chart__ring {
          animation: salesChannelSpin 1s linear infinite;
          border: 3px solid rgba(140, 162, 189, 0.2);
          border-top-color: rgba(139, 92, 246, 0.9);
          border-radius: 999px;
          height: 42px;
          width: 42px;
        }

        .sales-channel-chart__loading-text {
          color: #8ca2bd;
          font-size: 0.74rem;
          font-weight: 600;
          letter-spacing: 0;
        }

        @keyframes salesChannelSpin {
          to {
            transform: rotate(360deg);
          }
        }

        .sales-channel-legend {
          display: grid;
          gap: 0.7rem 1rem;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          margin-top: 0.45rem;
        }

        .sales-channel-legend__item {
          align-items: center;
          display: flex;
          gap: 0.5rem;
          min-width: 0;
          border-radius: 6px;
          padding: 2px 4px;
          transition: background 0.15s;
        }

        .sales-channel-legend__item--drillable:hover {
          background: rgba(139, 92, 246, 0.08);
        }

        .sales-channel-legend__dot {
          border-radius: 999px;
          flex: 0 0 12px;
          height: 12px;
          width: 12px;
        }

        .sales-channel-legend__text {
          color: #e9eff7;
          font-size: 0.8rem;
          font-weight: 600;
          letter-spacing: 0;
          line-height: 1.1rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .sales-channel-legend__pct {
          color: #8ca2bd;
          flex: 0 0 auto;
          font-size: 0.75rem;
          font-weight: 500;
          margin-left: auto;
          display: flex;
          align-items: center;
        }

        @media (max-width: 575.98px) {
          .sales-channel-legend {
            gap: 0.62rem 0.9rem;
            margin-top: 0.35rem;
          }

          .sales-channel-legend__text {
            font-size: 0.78rem;
            line-height: 1.06rem;
          }
        }
      `}</style>
    </Card>
  );
}
