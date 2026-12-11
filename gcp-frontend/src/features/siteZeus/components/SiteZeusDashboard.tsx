import React, { useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { Card, Col, Row, Badge, Form, Table } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import type {
  SiteZeusLocation,
  ZeusRecommendation,
  SiteZeusResponse,
} from "../data/siteZeusData";
import { apiGet } from "@/src/lib/api/client";

const SiteZeusMap = dynamic(() => import("./SiteZeusMapInner"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex align-items-center justify-content-center"
      style={{ height: 480, background: "#111", borderRadius: 8 }}
    >
      <span className="text-muted" style={{ fontSize: "0.85rem" }}>
        Loading map…
      </span>
    </div>
  ),
});

const REC_COLOR: Record<ZeusRecommendation, string> = {
  BelowModel: "#ef4444",
  MeetsModel: "#22c55e",
  AboveModel: "#eab308",
  SignificantlyAbove: "#8b5cf6",
};
const REC_LABEL: Record<ZeusRecommendation, string> = {
  BelowModel: "Below Model",
  MeetsModel: "On Model",
  AboveModel: "Above Model",
  SignificantlyAbove: "Sig. Above",
};

function fmt$(n: number) {
  return n === 0 ? "—" : "$" + Math.round(n).toLocaleString();
}
function fmtK(n: number) {
  return "$" + (n / 1000).toFixed(0) + "K";
}
function fmtPct(n: number) {
  return (n * 100).toFixed(0) + "%";
}

function KpiCard({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <Card
      className="custom-card text-center"
      style={{ background: "#16161a", border: "1px solid #2a2a35" }}
    >
      <Card.Body className="py-3 px-2">
        <div
          className="fw-semibold mb-1"
          style={{
            fontSize: "0.7rem",
            color: "#888",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
          }}
        >
          {label}
        </div>
        <div
          className="fw-bold"
          style={{ fontSize: "1.4rem", color: color || "#fff" }}
        >
          {value}
        </div>
        {sub && <div style={{ fontSize: "0.72rem", color: "#666" }}>{sub}</div>}
      </Card.Body>
    </Card>
  );
}

type SortCol = "revenue" | "predicted" | "diff" | "traffic" | "income";

export default function SiteZeusDashboard() {
  const [data, setData] = useState<SiteZeusResponse | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    apiGet<SiteZeusResponse>("/api/rusty/site-zeus")
      .then((result) => {
        if (active) setData(result);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);
  if (failed)
    return (
      <div className="alert alert-warning" role="alert">
        SiteZeus data is unavailable for this business context.
      </div>
    );
  if (!data)
    return (
      <div role="status" className="text-muted py-4">
        Loading SiteZeus data…
      </div>
    );
  return <SiteZeusDataView data={data} />;
}

function SiteZeusDataView({ data }: { data: SiteZeusResponse }) {
  const SITEZEUS_LOCATIONS = data.locations;
  const SITEZEUS_ACTIVE_LOCATIONS = useMemo(
    () => data.locations.filter((location) => location.isActive),
    [data.locations],
  );
  const SITEZEUS_REVENUE_STATS = data.revenueStats;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [sortCol, setSortCol] = useState<SortCol>("revenue");
  const [sortDir, setSortDir] = useState<-1 | 1>(-1);

  const selectedLoc = useMemo(
    () => SITEZEUS_LOCATIONS.find((l) => l.id === selectedId) ?? null,
    [selectedId, SITEZEUS_LOCATIONS],
  );

  const displayLocs = useMemo(() => {
    const base =
      filter === "active" ? SITEZEUS_ACTIVE_LOCATIONS : SITEZEUS_LOCATIONS;
    return [...base].sort((a, b) => {
      const dir = sortDir;
      if (sortCol === "revenue")
        return dir * (b.annualRevenue - a.annualRevenue);
      if (sortCol === "predicted")
        return (
          dir *
          ((b.zeustimate?.predicted ?? 0) - (a.zeustimate?.predicted ?? 0))
        );
      if (sortCol === "diff")
        return (
          dir *
          ((b.zeustimate?.auvDifference ?? 0) -
            (a.zeustimate?.auvDifference ?? 0))
        );
      if (sortCol === "traffic")
        return dir * ((b.traffic?.maxAadt ?? 0) - (a.traffic?.maxAadt ?? 0));
      if (sortCol === "income")
        return (
          dir *
          ((b.heatmap?.avg.medianHHIncome ?? 0) -
            (a.heatmap?.avg.medianHHIncome ?? 0))
        );
      return 0;
    });
  }, [filter, sortCol, sortDir, SITEZEUS_ACTIVE_LOCATIONS, SITEZEUS_LOCATIONS]);

  const toggle = (col: SortCol) => {
    if (sortCol === col) setSortDir((d) => (d === -1 ? 1 : -1));
    else {
      setSortCol(col);
      setSortDir(-1);
    }
  };
  const sortArrow = (col: SortCol) =>
    sortCol === col ? (sortDir === -1 ? " ↓" : " ↑") : "";

  // Network stats across active stores
  const avgTraffic = useMemo(() => {
    const locs = SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.traffic);
    return locs.length
      ? Math.round(
          locs.reduce((s, l) => s + (l.traffic?.maxAadt ?? 0), 0) / locs.length,
        )
      : 0;
  }, [SITEZEUS_ACTIVE_LOCATIONS]);
  const avgIncome = useMemo(() => {
    const locs = SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap);
    return locs.length
      ? Math.round(
          locs.reduce((s, l) => s + (l.heatmap?.avg.medianHHIncome ?? 0), 0) /
            locs.length,
        )
      : 0;
  }, [SITEZEUS_ACTIVE_LOCATIONS]);
  const avgTrendyEats = useMemo(() => {
    const locs = SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap);
    return locs.length
      ? (
          locs.reduce(
            (s, l) => s + (l.heatmap?.avg.trendyEatsPercentile ?? 0),
            0,
          ) / locs.length
        ).toFixed(0)
      : "—";
  }, [SITEZEUS_ACTIVE_LOCATIONS]);

  return (
    <div>
      <Seo title="SiteZeus Analytics" />
      <div className="d-flex align-items-center gap-3 mb-4">
        <div>
          <h4 className="fw-bold mb-0" style={{ color: "#fff" }}>
            SiteZeus Site Analytics
          </h4>
          <div style={{ fontSize: "0.75rem", color: "#666" }}>
            Project 31606 — Rusty Taco ·{" "}
            {SITEZEUS_REVENUE_STATS.activeLocations} active locations · real
            traffic + demographic data
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <Row className="g-3 mb-4">
        {[
          {
            label: "Active Stores",
            value: String(SITEZEUS_REVENUE_STATS.activeLocations),
            sub: `of ${SITEZEUS_REVENUE_STATS.totalLocations} total`,
          },
          {
            label: "Avg AUV",
            value: fmtK(SITEZEUS_REVENUE_STATS.avgAUV),
            sub: "active stores",
            color: "#a78bfa",
          },
          {
            label: "Top AUV",
            value: fmtK(SITEZEUS_REVENUE_STATS.maxAUV),
            sub: "3771|Plano TX",
            color: "#22c55e",
          },
          {
            label: "Avg Max AADT",
            value: avgTraffic.toLocaleString(),
            sub: "nearest major road",
            color: "#60a5fa",
          },
          {
            label: "Avg HH Income",
            value: fmtK(avgIncome),
            sub: "1-mile trade area",
            color: "#f59e0b",
          },
          {
            label: "Trendy Eats",
            value: avgTrendyEats + "th %ile",
            sub: "network avg",
            color: "#ec4899",
          },
        ].map((k) => (
          <Col xs={6} sm={4} md={2} key={k.label}>
            <KpiCard {...k} />
          </Col>
        ))}
      </Row>

      {/* Map + Detail */}
      <Row className="g-3 mb-4">
        <Col xl={8}>
          <Card
            className="custom-card h-100"
            style={{ background: "#16161a", border: "1px solid #2a2a35" }}
          >
            <Card.Header
              className="d-flex align-items-center justify-content-between"
              style={{
                background: "transparent",
                borderBottom: "1px solid #2a2a35",
              }}
            >
              <span className="fw-semibold" style={{ fontSize: "0.85rem" }}>
                Location Map
              </span>
              <div className="d-flex align-items-center gap-3">
                <Form.Check
                  type="switch"
                  id="heatmap-toggle"
                  label={
                    <span style={{ fontSize: "0.78rem", color: "#aaa" }}>
                      Weekday traffic heatmap
                    </span>
                  }
                  checked={showHeatmap}
                  onChange={(e) => setShowHeatmap(e.target.checked)}
                />
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    fontSize: "0.72rem",
                    color: "#666",
                  }}
                >
                  <span>
                    <span style={{ color: "#22c55e" }}>●</span> High AUV
                  </span>
                  <span>
                    <span style={{ color: "#eab308" }}>●</span> Mid
                  </span>
                  <span>
                    <span style={{ color: "#ef4444" }}>●</span> Low
                  </span>
                  <span>
                    <span style={{ color: "#374151" }}>●</span> Closed
                  </span>
                </div>
              </div>
            </Card.Header>
            <Card.Body className="p-0" style={{ height: 480 }}>
              <SiteZeusMap
                locations={SITEZEUS_LOCATIONS}
                selectedId={selectedId}
                onSelect={setSelectedId}
                showHeatmap={showHeatmap}
              />
            </Card.Body>
          </Card>
        </Col>

        <Col xl={4}>
          <Card
            className="custom-card h-100"
            style={{
              background: "#16161a",
              border: "1px solid #2a2a35",
              minHeight: 480,
            }}
          >
            {selectedLoc ? (
              <>
                <Card.Header
                  style={{
                    background: "transparent",
                    borderBottom: "1px solid #2a2a35",
                  }}
                >
                  <div className="fw-bold" style={{ color: "#fff" }}>
                    {selectedLoc.displayName}
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "#666" }}>
                    {selectedLoc.address}
                    <br />
                    {selectedLoc.city}, {selectedLoc.state} {selectedLoc.postal}
                  </div>
                  {!selectedLoc.isActive && (
                    <Badge bg="danger" style={{ fontSize: "0.7rem" }}>
                      Closed
                    </Badge>
                  )}
                </Card.Header>
                <Card.Body style={{ overflowY: "auto" }}>
                  <table style={{ width: "100%", fontSize: "0.82rem" }}>
                    <tbody>
                      <tr>
                        <td style={{ color: "#888", paddingBottom: 8 }}>
                          Actual AUV
                        </td>
                        <td
                          style={{
                            color:
                              selectedLoc.annualRevenue > 0
                                ? "#22c55e"
                                : "#555",
                          }}
                        >
                          {fmt$(selectedLoc.annualRevenue)}
                        </td>
                      </tr>
                      {selectedLoc.zeustimate && (
                        <>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 8 }}>
                              Zeustimate
                            </td>
                            <td style={{ color: "#a78bfa" }}>
                              {fmt$(selectedLoc.zeustimate.predicted)}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 8 }}>
                              Conf. Range
                            </td>
                            <td style={{ color: "#555", fontSize: "0.76rem" }}>
                              {fmt$(selectedLoc.zeustimate.lowerBound)} –{" "}
                              {fmt$(selectedLoc.zeustimate.upperBound)}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 8 }}>
                              Model Status
                            </td>
                            <td>
                              <Badge
                                style={{
                                  background:
                                    REC_COLOR[
                                      selectedLoc.zeustimate.recommendation
                                    ],
                                  fontSize: "0.7rem",
                                }}
                              >
                                {
                                  REC_LABEL[
                                    selectedLoc.zeustimate.recommendation
                                  ]
                                }
                              </Badge>
                            </td>
                          </tr>
                        </>
                      )}
                      {selectedLoc.traffic && (
                        <>
                          <tr>
                            <td colSpan={2}>
                              <hr
                                style={{
                                  borderColor: "#2a2a35",
                                  margin: "8px 0",
                                }}
                              />
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Max Road AADT
                            </td>
                            <td style={{ color: "#60a5fa" }}>
                              {selectedLoc.traffic.maxAadt.toLocaleString()}
                            </td>
                          </tr>
                          <tr>
                            <td colSpan={2} style={{ paddingBottom: 6 }}>
                              <div
                                style={{
                                  color: "#555",
                                  fontSize: "0.75rem",
                                  marginBottom: 4,
                                }}
                              >
                                Top roads nearby:
                              </div>
                              {selectedLoc.traffic.topRoads
                                .slice(0, 5)
                                .map((r) => (
                                  <div
                                    key={r.road}
                                    className="d-flex justify-content-between"
                                    style={{
                                      color: "#aaa",
                                      fontSize: "0.78rem",
                                      marginBottom: 2,
                                    }}
                                  >
                                    <span>{r.road}</span>
                                    <span style={{ color: "#60a5fa" }}>
                                      {r.aadt.toLocaleString()}
                                    </span>
                                  </div>
                                ))}
                            </td>
                          </tr>
                        </>
                      )}
                      {selectedLoc.heatmap && (
                        <>
                          <tr>
                            <td colSpan={2}>
                              <hr
                                style={{
                                  borderColor: "#2a2a35",
                                  margin: "8px 0",
                                }}
                              />
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Median HH Income
                            </td>
                            <td style={{ color: "#f59e0b" }}>
                              {fmt$(selectedLoc.heatmap.avg.medianHHIncome)}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Weekday Traffic
                            </td>
                            <td style={{ color: "#60a5fa" }}>
                              {selectedLoc.heatmap.avg.weekdayTraffic.toLocaleString()}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Lunch Spend (market)
                            </td>
                            <td style={{ color: "#aaa" }}>
                              {fmt$(selectedLoc.heatmap.avg.lunchSpend)}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Dinner Spend
                            </td>
                            <td style={{ color: "#aaa" }}>
                              {fmt$(selectedLoc.heatmap.avg.dinnerSpend)}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Restaurants Nearby
                            </td>
                            <td style={{ color: "#aaa" }}>
                              {selectedLoc.heatmap.avg.restaurantCount.toFixed(
                                0,
                              )}
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Trendy Eats %ile
                            </td>
                            <td style={{ color: "#ec4899" }}>
                              {selectedLoc.heatmap.avg.trendyEatsPercentile.toFixed(
                                0,
                              )}
                              th
                            </td>
                          </tr>
                          <tr>
                            <td style={{ color: "#888", paddingBottom: 6 }}>
                              Coffee Connoisseur %ile
                            </td>
                            <td style={{ color: "#ec4899" }}>
                              {selectedLoc.heatmap.avg.coffeeConnoisseurPercentile.toFixed(
                                0,
                              )}
                              th
                            </td>
                          </tr>
                        </>
                      )}
                    </tbody>
                  </table>
                </Card.Body>
              </>
            ) : (
              <Card.Body className="d-flex flex-column align-items-center justify-content-center">
                <div style={{ fontSize: "2rem", marginBottom: 12 }}>📍</div>
                <div style={{ color: "#666", fontSize: "0.85rem" }}>
                  Click a pin to see store details
                </div>
                <div className="mt-4 w-100" style={{ fontSize: "0.78rem" }}>
                  <div style={{ color: "#555", marginBottom: 8 }}>
                    Network snapshot (23 active stores):
                  </div>
                  {[
                    [
                      "Avg Weekday Traffic",
                      SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap).reduce(
                        (s, l) => s + (l.heatmap?.avg.weekdayTraffic ?? 0),
                        0,
                      ) /
                        SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap)
                          .length,
                      "#60a5fa",
                    ],
                    [
                      "Avg Lunch Spend",
                      SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap).reduce(
                        (s, l) => s + (l.heatmap?.avg.lunchSpend ?? 0),
                        0,
                      ) /
                        SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap)
                          .length,
                      "#aaa",
                    ],
                    [
                      "Avg Dinner Spend",
                      SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap).reduce(
                        (s, l) => s + (l.heatmap?.avg.dinnerSpend ?? 0),
                        0,
                      ) /
                        SITEZEUS_ACTIVE_LOCATIONS.filter((l) => l.heatmap)
                          .length,
                      "#aaa",
                    ],
                  ].map(([label, val, color]) => (
                    <div
                      key={label as string}
                      className="d-flex justify-content-between mb-1"
                    >
                      <span style={{ color: "#888" }}>{label as string}</span>
                      <span style={{ color: color as string }}>
                        {typeof val === "number"
                          ? val > 1000
                            ? fmt$(val)
                            : val.toFixed(0)
                          : val}
                      </span>
                    </div>
                  ))}
                </div>
              </Card.Body>
            )}
          </Card>
        </Col>
      </Row>

      {/* Store Performance Table */}
      <Card
        className="custom-card"
        style={{ background: "#16161a", border: "1px solid #2a2a35" }}
      >
        <Card.Header
          className="d-flex align-items-center justify-content-between"
          style={{
            background: "transparent",
            borderBottom: "1px solid #2a2a35",
          }}
        >
          <span className="fw-semibold" style={{ fontSize: "0.85rem" }}>
            Store Performance & Site Intelligence
          </span>
          <div className="d-flex gap-2">
            {(["active", "all"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                style={{
                  padding: "3px 10px",
                  fontSize: "0.75rem",
                  borderRadius: 4,
                  border: "none",
                  cursor: "pointer",
                  background: filter === f ? "#7c3aed" : "#2a2a35",
                  color: filter === f ? "#fff" : "#888",
                }}
              >
                {f === "active" ? "Active (23)" : "All (49)"}
              </button>
            ))}
          </div>
        </Card.Header>
        <Card.Body className="p-0">
          <div style={{ overflowX: "auto" }}>
            <Table
              hover
              style={{
                fontSize: "0.8rem",
                color: "#ccc",
                background: "transparent",
                margin: 0,
              }}
            >
              <thead style={{ background: "#1a1a22", color: "#888" }}>
                <tr>
                  <th style={{ padding: "10px 16px" }}>Store</th>
                  <th style={{ padding: "10px 16px" }}>Location</th>
                  <th
                    style={{ padding: "10px 16px", cursor: "pointer" }}
                    onClick={() => toggle("revenue")}
                  >
                    Actual AUV{sortArrow("revenue")}
                  </th>
                  <th
                    style={{ padding: "10px 16px", cursor: "pointer" }}
                    onClick={() => toggle("predicted")}
                  >
                    Model Pred.{sortArrow("predicted")}
                  </th>
                  <th
                    style={{ padding: "10px 16px", cursor: "pointer" }}
                    onClick={() => toggle("traffic")}
                  >
                    Max AADT{sortArrow("traffic")}
                  </th>
                  <th
                    style={{ padding: "10px 16px", cursor: "pointer" }}
                    onClick={() => toggle("income")}
                  >
                    Median Income{sortArrow("income")}
                  </th>
                  <th style={{ padding: "10px 16px" }}>Trendy Eats</th>
                  <th style={{ padding: "10px 16px" }}>Model Status</th>
                </tr>
              </thead>
              <tbody>
                {displayLocs.map((loc) => (
                  <tr
                    key={loc.id}
                    onClick={() => setSelectedId(loc.id)}
                    style={{
                      cursor: "pointer",
                      background: selectedId === loc.id ? "#1e1e2e" : undefined,
                      borderBottom: "1px solid #1e1e24",
                    }}
                  >
                    <td
                      style={{
                        padding: "9px 16px",
                        fontWeight: 600,
                        color: loc.isActive ? "#fff" : "#555",
                      }}
                    >
                      {loc.displayName}
                    </td>
                    <td style={{ padding: "9px 16px", color: "#666" }}>
                      {loc.city}, {loc.state}
                    </td>
                    <td
                      style={{
                        padding: "9px 16px",
                        color: loc.annualRevenue > 0 ? "#22c55e" : "#444",
                      }}
                    >
                      {fmt$(loc.annualRevenue)}
                    </td>
                    <td style={{ padding: "9px 16px", color: "#a78bfa" }}>
                      {loc.zeustimate ? fmt$(loc.zeustimate.predicted) : "—"}
                    </td>
                    <td style={{ padding: "9px 16px", color: "#60a5fa" }}>
                      {loc.traffic ? loc.traffic.maxAadt.toLocaleString() : "—"}
                    </td>
                    <td style={{ padding: "9px 16px", color: "#f59e0b" }}>
                      {loc.heatmap ? fmt$(loc.heatmap.avg.medianHHIncome) : "—"}
                    </td>
                    <td style={{ padding: "9px 16px", color: "#ec4899" }}>
                      {loc.heatmap
                        ? `${loc.heatmap.avg.trendyEatsPercentile.toFixed(0)}th`
                        : "—"}
                    </td>
                    <td style={{ padding: "9px 16px" }}>
                      {loc.zeustimate ? (
                        <Badge
                          style={{
                            background:
                              REC_COLOR[loc.zeustimate.recommendation],
                            fontSize: "0.7rem",
                          }}
                        >
                          {REC_LABEL[loc.zeustimate.recommendation]}
                        </Badge>
                      ) : !loc.isActive ? (
                        <Badge bg="secondary" style={{ fontSize: "0.7rem" }}>
                          Closed
                        </Badge>
                      ) : (
                        <span style={{ color: "#333" }}>—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>
    </div>
  );
}
