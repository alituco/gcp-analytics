import { accessFetch } from "@/src/lib/access/client";
import React, { useEffect, useState, useMemo } from "react";
import {
  Badge,
  ButtonGroup,
  Button,
  Card,
  Col,
  Form,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import Link from "next/link";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { withBase } from "@/src/lib/api/client";

type Period = "WTD" | "MTD" | "QTD" | "YTD" | "4W" | "13W";

interface StoreRanking {
  rank: number;
  storeId: string;
  storeKey: string;
  storeName: string;
  state: string;
  city: string;
  isComp: boolean;
  netSales: number;
  transCount: number;
  avgCheck: number;
  yoyPct: number;
  tags: string[];
}

interface RankingsResponse {
  brand: string;
  asOf: string;
  period: Period;
  start: string;
  end: string;
  rankings: StoreRanking[];
}

async function fetchRankings(period: Period): Promise<RankingsResponse> {
  const res = await accessFetch(
    withBase(`/api/rusty/store-rankings?period=${period}`),
    {
      credentials: "include",
    },
  );
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<RankingsResponse>;
}

const PERIOD_OPTIONS: { value: Period; label: string }[] = [
  { value: "WTD", label: "WTD" },
  { value: "MTD", label: "MTD" },
  { value: "QTD", label: "QTD" },
  { value: "YTD", label: "YTD" },
  { value: "4W", label: "4 Weeks" },
  { value: "13W", label: "13 Weeks" },
];

function fmt$(v: number) {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function YoyChip({ value }: { value: number }) {
  const pos = value >= 0;
  return (
    <span
      className={`d-inline-flex align-items-center gap-1 ${pos ? "text-success" : "text-danger"}`}
      style={{ fontSize: "11px" }}
    >
      <i className={`ri-arrow-${pos ? "up" : "down"}-s-line`}></i>
      {pos ? "+" : ""}
      {value.toFixed(1)}%
    </span>
  );
}

type SortKey = "rank" | "netSales" | "transCount" | "avgCheck" | "yoyPct";

const LeaderboardPage = () => {
  const { checking } = useRequireAnalyticsModule("leaderboard", {
    brandOverride: "rusty_taco",
  });
  const [period, setPeriod] = useState<Period>("MTD");
  const [data, setData] = useState<RankingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("rank");
  const [sortAsc, setSortAsc] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetchRankings(period)
      .then(setData)
      .catch((err) => console.error("[Leaderboard]", err))
      .finally(() => setLoading(false));
  }, [period]);

  const rows = useMemo(() => {
    if (!data) return [];
    let list = data.rankings;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (r) =>
          r.storeName.toLowerCase().includes(q) ||
          r.state.toLowerCase().includes(q) ||
          r.city.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }
    return [...list].sort((a, b) => {
      const av = a[sortKey] as number;
      const bv = b[sortKey] as number;
      return sortAsc ? av - bv : bv - av;
    });
  }, [data, search, sortKey, sortAsc]);

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(key);
      // For rank, ascending = best first (1 at top); for others, desc = highest first
      setSortAsc(key === "rank");
    }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col)
      return <i className="ri-expand-up-down-line text-muted ms-1 fs-11" />;
    return (
      <i
        className={`ri-arrow-${sortAsc ? "up" : "down"}-s-line text-primary ms-1 fs-11`}
      />
    );
  }

  if (checking) return null;

  const periodLabel =
    PERIOD_OPTIONS.find((p) => p.value === period)?.label ?? period;

  return (
    <>
      <Seo title="Store Leaderboard" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Store Leaderboard
          </h1>
          <p className="text-muted fs-13 mb-0">
            {data
              ? `${rows.length} stores · ${periodLabel} · ending ${data.asOf}`
              : "Loading…"}
          </p>
        </div>
        <ButtonGroup size="sm">
          {PERIOD_OPTIONS.map((opt) => (
            <Button
              key={opt.value}
              variant={period === opt.value ? "primary" : "outline-secondary"}
              onClick={() => setPeriod(opt.value)}
              style={{ fontSize: "11px" }}
            >
              {opt.label}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      <Card className="custom-card mb-3">
        <Card.Body className="py-2">
          <Row className="align-items-center g-2">
            <Col xs={12} md={5}>
              <div className="input-group input-group-sm">
                <span className="input-group-text bg-transparent border-end-0">
                  <i className="ri-search-line text-muted"></i>
                </span>
                <Form.Control
                  size="sm"
                  placeholder="Filter by name, state, city, or tag…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="border-start-0 ps-0"
                />
              </div>
            </Col>
            {data && (
              <Col xs={12} md="auto">
                <span className="text-muted fs-12">
                  <strong>{rows.length}</strong> of{" "}
                  <strong>{data.rankings.length}</strong> stores
                  {data.start && (
                    <>
                      {" "}
                      ·{" "}
                      <span className="text-muted">
                        {data.start} – {data.end}
                      </span>
                    </>
                  )}
                </span>
              </Col>
            )}
          </Row>
        </Card.Body>
      </Card>

      {loading ? (
        <div className="d-flex justify-content-center py-5">
          <Spinner animation="border" variant="primary" />
        </div>
      ) : (
        <Card className="custom-card">
          <Card.Body className="p-0">
            <div style={{ overflowX: "auto" }}>
              <Table hover className="mb-0" style={{ fontSize: "13px" }}>
                <thead>
                  <tr>
                    <th
                      className="ps-4 py-3 text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("rank")}
                    >
                      # <SortIcon col="rank" />
                    </th>
                    <th className="py-3 text-muted fw-medium">Store</th>
                    <th className="py-3 text-muted fw-medium">Location</th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("netSales")}
                    >
                      Net Sales <SortIcon col="netSales" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("yoyPct")}
                    >
                      YoY % <SortIcon col="yoyPct" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("transCount")}
                    >
                      Transactions <SortIcon col="transCount" />
                    </th>
                    <th
                      className="py-3 text-end text-muted fw-medium pe-4"
                      style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      onClick={() => handleSort("avgCheck")}
                    >
                      Avg Check <SortIcon col="avgCheck" />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.storeId}>
                      <td className="ps-4 py-3">
                        <span
                          className="fw-semibold"
                          style={{
                            color:
                              r.rank <= 3
                                ? "#f59e0b"
                                : r.rank <= 10
                                  ? "#10b981"
                                  : "#6e829f",
                          }}
                        >
                          {r.rank <= 3 && (
                            <i className="ri-medal-line me-1 fs-12"></i>
                          )}
                          {r.rank}
                        </span>
                      </td>
                      <td className="py-3">
                        <div className="d-flex align-items-center gap-2">
                          <Link
                            href={`/app/analytics/store/${r.storeId}`}
                            className="text-decoration-none fw-medium"
                          >
                            {r.storeName}
                          </Link>
                          {r.isComp && (
                            <Badge bg="info-transparent" className="fs-10 py-1">
                              COMP
                            </Badge>
                          )}
                        </div>
                        {r.tags.length > 0 && (
                          <div className="d-flex gap-1 mt-1 flex-wrap">
                            {r.tags.slice(0, 3).map((t) => (
                              <span
                                key={t}
                                className="badge rounded-pill"
                                style={{
                                  backgroundColor: "rgba(139,92,246,0.15)",
                                  color: "#8b5cf6",
                                  fontSize: "10px",
                                  padding: "2px 6px",
                                }}
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 text-muted">
                        {[r.city, r.state].filter(Boolean).join(", ")}
                      </td>
                      <td className="py-3 text-end fw-semibold">
                        {fmt$(r.netSales)}
                      </td>
                      <td className="py-3 text-end">
                        <YoyChip value={r.yoyPct} />
                      </td>
                      <td className="py-3 text-end text-muted">
                        {new Intl.NumberFormat("en-US").format(r.transCount)}
                      </td>
                      <td className="py-3 text-end text-muted pe-4">
                        ${r.avgCheck.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="text-center py-5 text-muted">
                        No stores found
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
          </Card.Body>
        </Card>
      )}
    </>
  );
};

LeaderboardPage.layout = "ContentLayout";
export default LeaderboardPage;
