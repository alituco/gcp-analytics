import React, { Fragment } from "react";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Card,
  Col,
  Form,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import type {
  RustyFranchiseeScorecardResponse,
  ScorecardPeriod,
  ScorecardStatus,
} from "../api/types";
import { useFranchiseeScorecard } from "../hooks/useFranchiseeScorecard";

function toYMDLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function defaultAsOfDateYMD(): string {
  const now = new Date();
  const localMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  );
  localMidnight.setDate(localMidnight.getDate() - 1);
  return toYMDLocal(localMidnight);
}

function ymdToLocalDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function formatPct(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

function formatPctPoints(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)} pts`;
}

function formatCurrency(value: number | null): string {
  if (value === null) return "N/A";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

function formatCurrencyDelta(
  currentValue: number | null,
  priorValue: number | null,
): string {
  if (currentValue === null || priorValue === null) return "N/A";
  return formatCurrency(currentValue - priorValue);
}

function formatSqft(value: number | null): string {
  if (value === null) return "N/A";
  return `${Math.round(value).toLocaleString("en-US")} sq ft`;
}

function formatHours(value: number | null): string {
  if (value === null) return "N/A";
  return `${value.toFixed(1)} hrs`;
}

function comparisonBadge(
  storeValue: number | null,
  peerValue: number | null,
): React.ReactNode {
  if (storeValue === null || peerValue === null || peerValue === 0) {
    return <Badge bg="secondary">N/A</Badge>;
  }
  const pctDelta = ((storeValue - peerValue) / Math.abs(peerValue)) * 100;
  if (pctDelta > 1) return <Badge bg="success">Above</Badge>;
  if (pctDelta < -1) return <Badge bg="danger">Below</Badge>;
  return <Badge bg="info">In Line</Badge>;
}

function statusBadge(status: ScorecardStatus) {
  if (status === "above_average") return <Badge bg="success">Above</Badge>;
  if (status === "average") return <Badge bg="info">In Line</Badge>;
  if (status === "below_average") return <Badge bg="danger">Below</Badge>;
  if (status === "no_ly_baseline") return <Badge bg="warning">No LY</Badge>;
  return <Badge bg="secondary">No Data</Badge>;
}

type SimpleRow = {
  label: string;
  value: string;
};

type OwnLastYearRow = {
  metric: string;
  current: string;
  lastYear: string;
  difference: string;
};

type PeerPerformanceRow = {
  metric: string;
  store: string;
  peerAvg: string;
  difference: string;
  status: React.ReactNode;
};

function buildOwnLastYearRows(
  scorecard: RustyFranchiseeScorecardResponse,
): OwnLastYearRow[] {
  const overview = scorecard.overview;
  return [
    {
      metric: "Net Sales",
      current: formatCurrency(overview.storeNetSales),
      lastYear: formatCurrency(overview.storeLyNetSales),
      difference: formatCurrencyDelta(
        overview.storeNetSales,
        overview.storeLyNetSales,
      ),
    },
    {
      metric: "Invoice Spend",
      current: formatCurrency(overview.storeInvoiceSpend),
      lastYear: formatCurrency(overview.storeLyInvoiceSpend),
      difference: formatCurrencyDelta(
        overview.storeInvoiceSpend,
        overview.storeLyInvoiceSpend,
      ),
    },
    {
      metric: "Comp %",
      current: "Current vs own LY",
      lastYear: "Own last-year baseline",
      difference: formatPct(overview.storeCompPct),
    },
  ];
}

function buildPeerGroupDetailRows(
  scorecard: RustyFranchiseeScorecardResponse,
  peerType: string,
  peerTypeLabel: string,
): { intro: string; rows: SimpleRow[] } {
  const overview = scorecard.overview;
  const peerCount =
    overview.peerStoreCount > 0
      ? `${overview.peerStoreCount} store${overview.peerStoreCount === 1 ? "" : "s"}`
      : "N/A";

  if (peerType === "similar_sqft") {
    return {
      intro: "This explains why these stores were selected as peers.",
      rows: [
        { label: "Peer Type", value: peerTypeLabel },
        { label: "Peer Basis", value: "Stores with similar square footage" },
        { label: "Store Sq Ft", value: formatSqft(overview.storeSqft) },
        { label: "Peer Avg Sq Ft", value: formatSqft(overview.peerAvgSqft) },
        { label: "Peer Count", value: peerCount },
      ],
    };
  }

  if (peerType === "net_sales_quartile") {
    return {
      intro: "This explains why these stores were selected as peers.",
      rows: [
        { label: "Peer Type", value: peerTypeLabel },
        {
          label: "Peer Basis",
          value: "Stores in the same net sales quartile",
        },
        {
          label: "Store Net Sales",
          value: formatCurrency(overview.storeNetSales),
        },
        {
          label: "Peer Avg Net Sales",
          value: formatCurrency(overview.peerAvgNetSales),
        },
        { label: "Peer Count", value: peerCount },
      ],
    };
  }

  if (peerType === "labor_hours_quartile") {
    return {
      intro: "This explains why these stores were selected as peers.",
      rows: [
        { label: "Peer Type", value: peerTypeLabel },
        {
          label: "Peer Basis",
          value: "Stores in the same labor hours quartile",
        },
        {
          label: "Store Labor Hours",
          value: formatHours(overview.storeLaborHours),
        },
        {
          label: "Peer Avg Labor Hours",
          value: formatHours(overview.peerAvgLaborHours),
        },
        { label: "Peer Count", value: peerCount },
      ],
    };
  }

  if (peerType === "invoice_quartile") {
    return {
      intro: "This explains why these stores were selected as peers.",
      rows: [
        { label: "Peer Type", value: peerTypeLabel },
        { label: "Peer Basis", value: "Stores with similar invoice spend" },
        {
          label: "Store Invoice Spend",
          value: formatCurrency(overview.storeInvoiceSpend),
        },
        {
          label: "Peer Avg Invoice Spend",
          value: formatCurrency(overview.peerAvgInvoiceSpend),
        },
        { label: "Peer Count", value: peerCount },
      ],
    };
  }

  return {
    intro: "This explains why these stores were selected as peers.",
    rows: [
      { label: "Peer Type", value: peerTypeLabel },
      { label: "Peer Basis", value: "All open comparable stores" },
      { label: "Peer Count", value: peerCount },
      {
        label: "Benchmark Type",
        value: "Broad benchmark across all open comp stores",
      },
    ],
  };
}

function buildPeerPerformanceRows(
  scorecard: RustyFranchiseeScorecardResponse,
): PeerPerformanceRow[] {
  const overview = scorecard.overview;
  return [
    {
      metric: "Comp %",
      store: formatPct(overview.storeCompPct),
      peerAvg: formatPct(overview.peerAvgCompPct),
      difference: formatPctPoints(overview.deltaPctPoints),
      status: statusBadge(overview.status),
    },
    {
      metric: "Net Sales",
      store: formatCurrency(overview.storeNetSales),
      peerAvg: formatCurrency(overview.peerAvgNetSales),
      difference: formatCurrencyDelta(
        overview.storeNetSales,
        overview.peerAvgNetSales,
      ),
      status: comparisonBadge(overview.storeNetSales, overview.peerAvgNetSales),
    },
    {
      metric: "Invoice Spend",
      store: formatCurrency(overview.storeInvoiceSpend),
      peerAvg: formatCurrency(overview.peerAvgInvoiceSpend),
      difference: formatCurrencyDelta(
        overview.storeInvoiceSpend,
        overview.peerAvgInvoiceSpend,
      ),
      status: comparisonBadge(
        overview.storeInvoiceSpend,
        overview.peerAvgInvoiceSpend,
      ),
    },
  ];
}

function renderPeriodComparisonTable(
  rows: RustyFranchiseeScorecardResponse["byPeriod"],
  selectedPeriod: ScorecardPeriod,
) {
  return (
    <Table responsive hover size="sm" className="mb-0 align-middle">
      <thead>
        <tr>
          <th>Period</th>
          <th>Comp %</th>
          <th>Peer Avg Comp %</th>
          <th>Net Sales</th>
          <th>Peer Avg Net Sales</th>
          <th>Invoice Spend</th>
          <th>Peer Avg Invoice Spend</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const active = row.period === selectedPeriod;
          return (
            <tr key={row.period} className={active ? "table-primary" : ""}>
              <td className="fw-semibold">{row.period}</td>
              <td>{formatPct(row.storeCompPct)}</td>
              <td>{formatPct(row.peerAvgCompPct)}</td>
              <td>{formatCurrency(row.storeNetSales)}</td>
              <td>{formatCurrency(row.peerAvgNetSales)}</td>
              <td>{formatCurrency(row.storeInvoiceSpend)}</td>
              <td>{formatCurrency(row.peerAvgInvoiceSpend)}</td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export default function FranchiseeScorecardDashboard() {
  const {
    selectedDate,
    selectedPeriod,
    selectedPeerType,
    peerTypeOptions,
    storeOptions,
    selectedStoreId,
    scorecard,
    loadingStores,
    loadingScorecard,
    error,
    periodOptions,
    setSelectedDate,
    setSelectedPeriod,
    setSelectedPeerType,
    setSelectedStoreId,
  } = useFranchiseeScorecard();

  const selectedPeerTypeLabel =
    peerTypeOptions.find((peer) => peer.value === selectedPeerType)?.label ??
    "Selected Peer Type";

  const ownLastYearRows = scorecard ? buildOwnLastYearRows(scorecard) : [];
  const peerDetailBlock = scorecard
    ? buildPeerGroupDetailRows(
        scorecard,
        selectedPeerType,
        selectedPeerTypeLabel,
      )
    : null;
  const peerPerformanceRows = scorecard
    ? buildPeerPerformanceRows(scorecard)
    : [];

  return (
    <Fragment>
      <Seo title="Franchisee Scorecard" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Franchisee Scorecard
          </h1>
          <div className="text-muted fs-13">
            Compare a selected store to its own last year and to a selected peer
            group.
          </div>
        </div>
      </div>

      <Card className="custom-card mb-4">
        <Card.Body>
          <Row className="g-3 align-items-end">
            <Col xl={3} lg={6}>
              <Form.Label className="text-muted mb-1">Store</Form.Label>
              <Form.Select
                value={selectedStoreId ?? ""}
                onChange={(e) => {
                  const next = Number.parseInt(e.target.value, 10);
                  if (!Number.isFinite(next) || next <= 0) return;
                  setSelectedStoreId(next);
                }}
                disabled={loadingStores || storeOptions.length === 0}
              >
                {storeOptions.map((store) => (
                  <option key={store.storeIdNum} value={store.storeIdNum}>
                    {store.label}
                  </option>
                ))}
              </Form.Select>
            </Col>

            <Col xl={3} lg={6}>
              <Form.Label
                className="text-muted mb-1"
                title="Peer Type determines which stores the selected store is compared against."
              >
                Peer Type
              </Form.Label>
              <Form.Select
                value={selectedPeerType}
                onChange={(e) => {
                  const next = e.target.value;
                  if (!next) return;
                  setSelectedPeerType(next as typeof selectedPeerType);
                }}
                disabled={loadingStores || storeOptions.length === 0}
              >
                {peerTypeOptions.map((peerType) => (
                  <option key={peerType.value} value={peerType.value}>
                    {peerType.label}
                  </option>
                ))}
              </Form.Select>
            </Col>

            <Col xl={2} lg={6}>
              <Form.Label className="text-muted mb-1">As Of</Form.Label>
              <Form.Control
                type="date"
                value={toYMDLocal(selectedDate)}
                max={defaultAsOfDateYMD()}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  const maxDate = defaultAsOfDateYMD();
                  const safeYmd = val > maxDate ? maxDate : val;
                  setSelectedDate(ymdToLocalDate(safeYmd));
                }}
              />
            </Col>

            <Col xl={4} lg={6}>
              <Form.Label className="text-muted mb-1">Period</Form.Label>
              <div>
                <ButtonGroup>
                  {periodOptions.map((period) => (
                    <Button
                      key={period}
                      variant={selectedPeriod === period ? "primary" : "light"}
                      onClick={() => setSelectedPeriod(period)}
                    >
                      {period}
                    </Button>
                  ))}
                </ButtonGroup>
              </div>
            </Col>
          </Row>
        </Card.Body>
      </Card>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loadingStores || loadingScorecard ? (
        <Card className="custom-card">
          <Card.Body className="py-5 text-center">
            <Spinner animation="border" />
            <div className="text-muted mt-2">Loading scorecard...</div>
          </Card.Body>
        </Card>
      ) : null}

      {!loadingStores && storeOptions.length === 0 ? (
        <Card className="custom-card">
          <Card.Body>
            <Alert className="mb-0" variant="warning">
              No selectable Rusty stores found in your Plum checklist.
            </Alert>
          </Card.Body>
        </Card>
      ) : null}

      {!loadingStores && !loadingScorecard && scorecard && peerDetailBlock ? (
        <Fragment>
          <Card className="custom-card mb-4">
            <Card.Header>
              <Card.Title className="mb-1">Store vs Own Last Year</Card.Title>
              <div className="text-muted fs-12">
                Shows how the selected store performed against its own last-year
                baseline for the selected period.
              </div>
            </Card.Header>
            <Card.Body>
              <Table responsive className="mb-0 align-middle">
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>Current</th>
                    <th>Last Year</th>
                    <th>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {ownLastYearRows.map((row) => (
                    <tr key={row.metric}>
                      <td className="fw-semibold">{row.metric}</td>
                      <td>{row.current}</td>
                      <td>{row.lastYear}</td>
                      <td>{row.difference}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card.Body>
          </Card>

          <Card className="custom-card mb-4">
            <Card.Header>
              <Card.Title className="mb-1">Store vs Peer Group</Card.Title>
              <div className="text-muted fs-12">
                See who the peers are for the selected peer type, then compare
                the selected store against them.
              </div>
            </Card.Header>
            <Card.Body>
              <div className="mb-4">
                <div className="fw-semibold fs-14 mb-1">Peer Group Details</div>
                <div className="text-muted fs-12 mb-2">
                  {peerDetailBlock.intro}
                </div>
                <Table responsive size="sm" className="mb-0 align-middle">
                  <tbody>
                    {peerDetailBlock.rows.map((row) => (
                      <tr key={row.label}>
                        <th
                          className="text-muted fw-medium"
                          style={{ width: "34%" }}
                        >
                          {row.label}
                        </th>
                        <td className="fw-semibold">{row.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>

              <div className="border-top pt-4">
                <div className="fw-semibold fs-14 mb-1">
                  Performance vs Peers
                </div>
                <div className="text-muted fs-12 mb-3">
                  Compares the selected store&apos;s performance to the selected
                  peer group for the current period.
                </div>
                <Table responsive className="mb-0 align-middle">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      <th>Store</th>
                      <th>Peer Avg</th>
                      <th>Difference</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {peerPerformanceRows.map((row) => (
                      <tr key={row.metric}>
                        <td className="fw-semibold">{row.metric}</td>
                        <td>{row.store}</td>
                        <td>{row.peerAvg}</td>
                        <td>{row.difference}</td>
                        <td>{row.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>

          <Card className="custom-card">
            <Card.Header>
              <Card.Title className="mb-1">Period Comparison</Card.Title>
              <div className="text-muted fs-12">
                Secondary view across WTD, PTD, QTD, and YTD.
              </div>
            </Card.Header>
            <Card.Body>
              {renderPeriodComparisonTable(scorecard.byPeriod, selectedPeriod)}
            </Card.Body>
          </Card>
        </Fragment>
      ) : null}
    </Fragment>
  );
}
