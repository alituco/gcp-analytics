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

import { useFranchiseeScorecard } from "../hooks/useFranchiseeScorecard";
import type { ScorecardStatus } from "../api/types";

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

function formatDelta(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)} pp`;
}

function formatCurrency(value: number | null): string {
  if (value === null) return "N/A";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSqft(value: number | null): string {
  if (value === null) return "N/A";
  return `${Math.round(value).toLocaleString("en-US")} sq ft`;
}

function formatLaborHours(value: number | null): string {
  if (value === null) return "N/A";
  return `${value.toFixed(2)} hrs`;
}

function comparisonBadge(
  storeValue: number | null,
  peerValue: number | null,
): React.ReactNode {
  if (storeValue === null || peerValue === null || peerValue === 0) {
    return <Badge bg="secondary">N/A</Badge>;
  }
  const pctDelta = ((storeValue - peerValue) / Math.abs(peerValue)) * 100;
  if (pctDelta > 1) {
    return <Badge bg="success">Above Average</Badge>;
  }
  if (pctDelta < -1) {
    return <Badge bg="danger">Below Average</Badge>;
  }
  return <Badge bg="info">Average</Badge>;
}

function statusBadge(status: ScorecardStatus) {
  if (status === "above_average") {
    return <Badge bg="success">Above Average</Badge>;
  }
  if (status === "average") {
    return <Badge bg="info">Average</Badge>;
  }
  if (status === "below_average") {
    return <Badge bg="danger">Below Average</Badge>;
  }
  if (status === "no_ly_baseline") {
    return <Badge bg="warning">No LY Baseline</Badge>;
  }
  return <Badge bg="secondary">Not Comp / No Data</Badge>;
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

  const showSqftColumns = selectedPeerType === "similar_sqft";
  const showLaborColumns =
    selectedPeerType === "labor_hours_quartile" ||
    selectedPeerType === "net_sales_quartile";
  const showInvoiceColumns = selectedPeerType === "invoice_quartile";
  const showActualsTable = selectedPeerType !== "all_comp";

  const formattedDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return (
    <Fragment>
      <Seo title="Franchisee Score Card" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Franchisee Score Card
          </h1>
          <div className="text-muted fs-13">
            Performance vs brand-wide comp peers
          </div>
        </div>
      </div>

      <Card className="custom-card mb-4">
        <Card.Body className="d-flex flex-wrap align-items-end gap-3">
          <div>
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
          </div>

          <div style={{ minWidth: "340px" }}>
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
          </div>

          <div style={{ minWidth: "280px" }}>
            <Form.Label className="text-muted mb-1">Peer Type</Form.Label>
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
          </div>

          <div className="flex-grow-1">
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
          </div>

          <div className="text-muted fs-12 ms-auto">{formattedDate}</div>
        </Card.Body>
      </Card>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loadingStores || loadingScorecard ? (
        <Card className="custom-card">
          <Card.Body className="py-5 text-center">
            <Spinner animation="border" />
            <div className="text-muted mt-2">Loading score card...</div>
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

      {!loadingStores && !loadingScorecard && scorecard ? (
        <Fragment>
          <Row className="mb-4">
            <Col xl={3} md={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">
                    Your Comp % (vs Your LY)
                  </div>
                  <div className="fw-semibold fs-20">
                    {formatPct(scorecard.overview.storeCompPct)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col xl={3} md={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">
                    Peer Avg Comp % (Each Peer vs Its LY)
                  </div>
                  <div className="fw-semibold fs-20">
                    {formatPct(scorecard.overview.peerAvgCompPct)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col xl={3} md={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Delta vs Peer</div>
                  <div className="fw-semibold fs-20">
                    {formatDelta(scorecard.overview.deltaPctPoints)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col xl={3} md={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Percentile</div>
                  <div className="fw-semibold fs-20">
                    {scorecard.overview.percentile === null
                      ? "N/A"
                      : `${scorecard.overview.percentile}%`}
                  </div>
                </Card.Body>
              </Card>
            </Col>
          </Row>

          <Card className="custom-card">
            <Card.Header className="d-flex flex-wrap align-items-center justify-content-between gap-2">
              <div>
                <Card.Title className="mb-0">
                  {scorecard.store.storeName} (#{scorecard.store.storeIdNum})
                </Card.Title>
                <div className="text-muted fs-12">
                  Selected period: {scorecard.selectedPeriod}
                </div>
              </div>
              <div className="d-flex align-items-center gap-2">
                {statusBadge(scorecard.overview.status)}
              </div>
            </Card.Header>
            <Card.Body className="p-0">
              <div className="px-3 pt-3 pb-2 border-bottom bg-light">
                <div className="fw-semibold fs-14">
                  Performance Comparison (Like-for-Like)
                </div>
                <div className="text-muted fs-12">
                  This top table compares growth rates, not raw dollars. Your
                  Comp % is your store vs its own last-year baseline. Peer Avg
                  Comp % is each peer store vs that peer store&apos;s own
                  last-year baseline, then averaged.
                </div>
              </div>
              <Table responsive hover className="mb-0 align-middle">
                <thead>
                  <tr>
                    <th>Period</th>
                    <th>Your Comp % (vs Your LY)</th>
                    <th>Peer Avg Comp % (Peers vs Their LY)</th>
                    <th>Delta (You vs Peer Avg)</th>
                    <th>Percentile</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {scorecard.byPeriod.map((row) => {
                    const active = row.period === scorecard.selectedPeriod;
                    return (
                      <tr
                        key={row.period}
                        className={active ? "table-primary" : ""}
                      >
                        <td className="fw-semibold">{row.period}</td>
                        <td>{formatPct(row.storeCompPct)}</td>
                        <td>{formatPct(row.peerAvgCompPct)}</td>
                        <td>{formatDelta(row.deltaPctPoints)}</td>
                        <td>
                          {row.percentile === null
                            ? "N/A"
                            : `${row.percentile}%`}
                        </td>
                        <td>{statusBadge(row.status)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>

              {showActualsTable ? (
                <div className="border-top">
                  <div className="px-3 pt-3 pb-2">
                    <div className="fw-semibold fs-14">
                      Actuals vs Peer Average
                    </div>
                    <div className="text-muted fs-12">
                      Net sales and square footage compared with selected peer
                      cohort.
                      {showInvoiceColumns
                        ? " Stores with fewer than 4 invoices per month are excluded from invoice quartile calculations."
                        : ""}
                    </div>
                  </div>
                  <Table responsive hover className="mb-0 align-middle">
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th>Store Net Sales</th>
                        <th>Peer Avg Net Sales</th>
                        <th>Net Sales Status</th>
                        {showSqftColumns ? (
                          <React.Fragment>
                            <th>Store Sq Ft</th>
                            <th>Peer Avg Sq Ft</th>
                          </React.Fragment>
                        ) : null}
                        {showLaborColumns ? (
                          <React.Fragment>
                            <th>Store Labor Hours</th>
                            <th>Peer Avg Labor Hours</th>
                          </React.Fragment>
                        ) : null}
                        {showInvoiceColumns ? (
                          <React.Fragment>
                            <th>Store Invoice Spend</th>
                            <th>Peer Avg Invoice Spend</th>
                          </React.Fragment>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {scorecard.byPeriod.map((row) => {
                        const active = row.period === scorecard.selectedPeriod;
                        return (
                          <tr
                            key={`${row.period}_actuals`}
                            className={active ? "table-primary" : ""}
                          >
                            <td className="fw-semibold">{row.period}</td>
                            <td>{formatCurrency(row.storeNetSales)}</td>
                            <td>{formatCurrency(row.peerAvgNetSales)}</td>
                            <td>
                              {comparisonBadge(
                                row.storeNetSales,
                                row.peerAvgNetSales,
                              )}
                            </td>
                            {showSqftColumns ? (
                              <React.Fragment>
                                <td>{formatSqft(row.storeSqft)}</td>
                                <td>{formatSqft(row.peerAvgSqft)}</td>
                              </React.Fragment>
                            ) : null}
                            {showLaborColumns ? (
                              <React.Fragment>
                                <td>{formatLaborHours(row.storeLaborHours)}</td>
                                <td>
                                  {formatLaborHours(row.peerAvgLaborHours)}
                                </td>
                              </React.Fragment>
                            ) : null}
                            {showInvoiceColumns ? (
                              <React.Fragment>
                                <td>{formatCurrency(row.storeInvoiceSpend)}</td>
                                <td>
                                  {formatCurrency(row.peerAvgInvoiceSpend)}
                                </td>
                              </React.Fragment>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </div>
              ) : null}
            </Card.Body>
          </Card>
        </Fragment>
      ) : null}
    </Fragment>
  );
}
