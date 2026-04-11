import React, { Fragment, useMemo } from "react";
import { Alert, Button, Dropdown } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import type {
  RustyFranchiseeScorecardResponse,
  ScorecardMetricRank,
  ScorecardPeerType,
  ScorecardPeriod,
  ScorecardStatus,
} from "../api/types";
import { useFranchiseeScorecard } from "../hooks/useFranchiseeScorecard";

type ScorecardDropdownToggleProps =
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    children: React.ReactNode;
  };

const ScorecardDropdownToggle = React.forwardRef<
  HTMLButtonElement,
  ScorecardDropdownToggleProps
>(({ children, onClick, ...props }, ref) => (
  <button
    {...props}
    ref={ref}
    type="button"
    onClick={(event) => {
      event.preventDefault();
      onClick?.(event);
    }}
  >
    {children}
  </button>
));

ScorecardDropdownToggle.displayName = "ScorecardDropdownToggle";

function formatAsOfDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function formatPct(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

function formatPctUnsigned(value: number | null): string {
  if (value === null) return "N/A";
  return `${value.toFixed(1)}%`;
}

function formatPctPoints(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)} pts`;
}

function formatSignedPct(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

function cogsPctOfNetSales(
  cogsValue: number | null,
  netSalesValue: number | null,
): number | null {
  if (
    cogsValue === null ||
    netSalesValue === null ||
    !Number.isFinite(cogsValue) ||
    !Number.isFinite(netSalesValue) ||
    netSalesValue <= 0
  ) {
    return null;
  }
  return (cogsValue / netSalesValue) * 100;
}

function formatCurrency(value: number | null): string {
  if (value === null) return "N/A";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatCurrencyDeltaNoPlus(
  currentValue: number | null,
  priorValue: number | null,
): string {
  if (currentValue === null || priorValue === null) return "N/A";
  const delta = currentValue - priorValue;
  const absFormatted = formatCurrency(Math.abs(delta));
  return delta < 0 ? `-${absFormatted}` : absFormatted;
}

function formatHours(value: number | null): string {
  if (value === null) return "N/A";
  return `${value.toFixed(1)} hrs`;
}

function formatHoursDeltaNoPlus(
  currentValue: number | null,
  priorValue: number | null,
): string {
  if (currentValue === null || priorValue === null) return "N/A";
  const delta = currentValue - priorValue;
  const absFormatted = `${Math.abs(delta).toFixed(1)} hrs`;
  return delta < 0 ? `-${absFormatted}` : absFormatted;
}

function formatSqft(value: number | null): string {
  if (value === null) return "N/A";
  return `${Math.round(value).toLocaleString("en-US")} sq ft`;
}

function formatRank(rank: number | null, count: number): string {
  if (rank === null || count <= 0) return "Rank N/A";
  return `Rank #${rank}/${count}`;
}

function formatRankPair(rank: ScorecardMetricRank): string {
  return `${formatRank(rank.totalRank, rank.totalCount)} total · ${formatRank(rank.cohortRank, rank.cohortCount)} cohort`;
}

function formatPeriodLabel(period: ScorecardPeriod): string {
  if (period === "WTD") return "Previous Week";
  return period;
}

type Tone = "positive" | "negative" | "neutral" | "muted";

function toneFromNumber(value: number | null): Tone {
  if (value === null) return "muted";
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "neutral";
}

function toneFromCurrencyDelta(
  currentValue: number | null,
  priorValue: number | null,
): Tone {
  if (currentValue === null || priorValue === null) return "muted";
  return toneFromNumber(currentValue - priorValue);
}

function toneClass(tone: Tone): string {
  return `franchisee-scorecard-v2__tone--${tone}`;
}

function relativeBarWidths(
  first: number | null,
  second: number | null,
): { first: number; second: number } {
  const firstAbs = Math.abs(first ?? 0);
  const secondAbs = Math.abs(second ?? 0);
  const maxAbs = Math.max(firstAbs, secondAbs);
  if (maxAbs <= 0) return { first: 0, second: 0 };

  const widthFor = (value: number | null): number => {
    if (value === null) return 0;
    return Math.max(0, Math.min(100, (Math.abs(value) / maxAbs) * 100));
  };

  return {
    first: widthFor(first),
    second: widthFor(second),
  };
}

const COMP_GROWTH_BAR_MAX_ABS_PCT = 15;

function compGrowthBarWidths(
  first: number | null,
  second: number | null,
): { first: number; second: number } {
  const widthFor = (value: number | null): number => {
    if (value === null) return 0;
    const abs = Math.abs(value);
    if (abs <= 0) return 0;
    const pct = Math.min(100, (abs / COMP_GROWTH_BAR_MAX_ABS_PCT) * 100);
    return Math.max(6, pct);
  };

  return {
    first: widthFor(first),
    second: widthFor(second),
  };
}

function compDeltaBadgeText(deltaPctPoints: number | null): string {
  if (deltaPctPoints === null) return "No peer delta";
  if (deltaPctPoints === 0) return "0.0 pts in line";
  const sign = deltaPctPoints > 0 ? "+" : "-";
  const direction = deltaPctPoints > 0 ? "ahead" : "behind";
  return `${sign}${Math.abs(deltaPctPoints).toFixed(1)} pts ${direction}`;
}

function netSalesDeltaPctVsPeers(
  storeNetSales: number | null,
  peerAvgNetSales: number | null,
): number | null {
  if (
    storeNetSales === null ||
    peerAvgNetSales === null ||
    peerAvgNetSales === 0
  ) {
    return null;
  }
  const pct =
    ((storeNetSales - peerAvgNetSales) / Math.abs(peerAvgNetSales)) * 100;
  return Math.round(pct * 10) / 10;
}

function netSalesDeltaBadgeText(
  storeNetSales: number | null,
  peerAvgNetSales: number | null,
): string {
  const pct = netSalesDeltaPctVsPeers(storeNetSales, peerAvgNetSales);
  if (pct === null) return "No peer delta";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}% vs peers`;
}

function statusMeta(status: ScorecardStatus): {
  label: string;
  tone: Tone;
  icon: string;
} {
  if (status === "above_average") {
    return { label: "Above", tone: "positive", icon: "↗" };
  }
  if (status === "average") {
    return { label: "In Line", tone: "neutral", icon: "—" };
  }
  if (status === "below_average") {
    return { label: "Below", tone: "negative", icon: "↘" };
  }
  if (status === "no_ly_baseline") {
    return { label: "No LY", tone: "muted", icon: "•" };
  }
  return { label: "No Data", tone: "muted", icon: "•" };
}

function peerTypeIcon(peerType: ScorecardPeerType): string {
  switch (peerType) {
    case "similar_sqft":
      return "ri-ruler-2-line";
    case "net_sales_quartile":
      return "ri-line-chart-line";
    case "labor_hours_quartile":
      return "ri-team-line";
    case "cogs_quartile":
    case "invoice_quartile":
      return "ri-restaurant-2-line";
    case "all_comp":
    default:
      return "ri-building-line";
  }
}

function buildPeerContext(
  scorecard: RustyFranchiseeScorecardResponse,
  peerType: ScorecardPeerType,
): { title: string; detail: string } {
  const overview = scorecard.overview;
  const peerStoreCount =
    overview.peerStoreCount > 0 ? `${overview.peerStoreCount}` : "N/A";

  if (peerType === "labor_hours_quartile") {
    return {
      title: "Matched by Labor Hours",
      detail: `Your store: ${formatHours(overview.storeLaborHours)} · Peer avg: ${formatHours(overview.peerAvgLaborHours)} · ${peerStoreCount} peer stores`,
    };
  }

  if (peerType === "similar_sqft") {
    return {
      title: "Matched by Square Feet",
      detail: `Your store: ${formatSqft(overview.storeSqft)} · Peer avg: ${formatSqft(overview.peerAvgSqft)} · ${peerStoreCount} peer stores`,
    };
  }

  if (peerType === "net_sales_quartile") {
    return {
      title: "Matched by Net Sales",
      detail: `Your store: ${formatCurrency(overview.storeNetSales)} · Peer avg: ${formatCurrency(overview.peerAvgNetSales)} · ${peerStoreCount} peer stores`,
    };
  }

  if (peerType === "cogs_quartile" || peerType === "invoice_quartile") {
    return {
      title: "Matched by COGS (Food + Bev)",
      detail: `Your store: ${formatCurrency(overview.storeInvoiceSpend)} · Peer avg: ${formatCurrency(overview.peerAvgInvoiceSpend)} · ${peerStoreCount} peer stores`,
    };
  }

  return {
    title: "Matched by Open Comp Stores",
    detail: `${peerStoreCount} peer stores in the broad comp benchmark`,
  };
}

function renderAllPeriodsTable(
  scorecard: RustyFranchiseeScorecardResponse,
  selectedPeriod: ScorecardPeriod,
  selectedPeerType: ScorecardPeerType,
) {
  const cogsCenteredTable =
    selectedPeerType === "cogs_quartile" ||
    selectedPeerType === "invoice_quartile";
  const periodRows = cogsCenteredTable
    ? scorecard.byPeriod.filter((row) => row.period !== "WTD")
    : scorecard.byPeriod;

  return (
    <div className="franchisee-scorecard-v2__table-shell">
      <table
        className="franchisee-scorecard-v2__table"
        aria-label="All Periods"
      >
        <thead>
          {cogsCenteredTable ? (
            <tr>
              <th>Period</th>
              <th>COGS (Food + Bev)</th>
              <th>Peer Avg COGS</th>
              <th>COGS Delta</th>
              <th>COGS % Net Sales</th>
              <th>Peer COGS % Net Sales</th>
              <th>Net Sales</th>
              <th>Peer Avg Net Sales</th>
              <th>Net Sales Delta</th>
              <th>Labor %</th>
              <th>Peer Labor %</th>
            </tr>
          ) : (
            <tr>
              <th>Period</th>
              <th>Comp %</th>
              <th>Peer Avg</th>
              <th>Delta</th>
              <th>Net Sales</th>
              <th>Labor %</th>
              <th>Peer Labor %</th>
              <th>COGS (Food + Bev)</th>
              <th>Status</th>
            </tr>
          )}
        </thead>
        <tbody>
          {periodRows.map((row) => {
            const rowStatus = statusMeta(row.status);
            const rowClass =
              row.period === selectedPeriod
                ? "franchisee-scorecard-v2__table-row franchisee-scorecard-v2__table-row--active"
                : "franchisee-scorecard-v2__table-row";
            const storeCogsPct = cogsPctOfNetSales(
              row.storeInvoiceSpend,
              row.storeNetSales,
            );
            const peerCogsPct = cogsPctOfNetSales(
              row.peerAvgInvoiceSpend,
              row.peerAvgNetSales,
            );
            return (
              <tr className={rowClass} key={row.period}>
                {cogsCenteredTable ? (
                  <Fragment>
                    <td>{formatPeriodLabel(row.period)}</td>
                    <td>{formatCurrency(row.storeInvoiceSpend)}</td>
                    <td>{formatCurrency(row.peerAvgInvoiceSpend)}</td>
                    <td
                      className={toneClass(
                        toneFromCurrencyDelta(
                          row.storeInvoiceSpend,
                          row.peerAvgInvoiceSpend,
                        ),
                      )}
                    >
                      {formatCurrencyDeltaNoPlus(
                        row.storeInvoiceSpend,
                        row.peerAvgInvoiceSpend,
                      )}
                    </td>
                    <td>{formatPctUnsigned(storeCogsPct)}</td>
                    <td>{formatPctUnsigned(peerCogsPct)}</td>
                    <td>{formatCurrency(row.storeNetSales)}</td>
                    <td>{formatCurrency(row.peerAvgNetSales)}</td>
                    <td
                      className={toneClass(
                        toneFromCurrencyDelta(
                          row.storeNetSales,
                          row.peerAvgNetSales,
                        ),
                      )}
                    >
                      {formatCurrencyDeltaNoPlus(
                        row.storeNetSales,
                        row.peerAvgNetSales,
                      )}
                    </td>
                    <td>{formatPctUnsigned(row.storeLaborPct)}</td>
                    <td>{formatPctUnsigned(row.peerAvgLaborPct)}</td>
                  </Fragment>
                ) : (
                  <Fragment>
                    <td>{formatPeriodLabel(row.period)}</td>
                    <td className={toneClass(toneFromNumber(row.storeCompPct))}>
                      {formatPct(row.storeCompPct)}
                    </td>
                    <td>{formatPct(row.peerAvgCompPct)}</td>
                    <td
                      className={toneClass(toneFromNumber(row.deltaPctPoints))}
                    >
                      {formatPctPoints(row.deltaPctPoints)}
                    </td>
                    <td>{formatCurrency(row.storeNetSales)}</td>
                    <td>{formatPctUnsigned(row.storeLaborPct)}</td>
                    <td>{formatPctUnsigned(row.peerAvgLaborPct)}</td>
                    <td>{formatCurrency(row.storeInvoiceSpend)}</td>
                    <td>
                      <span
                        className={`franchisee-scorecard-v2__status-pill franchisee-scorecard-v2__status-pill--${rowStatus.tone}`}
                      >
                        <span className="franchisee-scorecard-v2__status-icon">
                          {rowStatus.icon}
                        </span>
                        {rowStatus.label}
                      </span>
                    </td>
                  </Fragment>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type ComparisonRow = {
  label: string;
  storeValue: string;
  rankLabel: string;
  peerLabel: string;
  deltaValue: string;
  deltaTone: Tone;
};

function buildPeerComparisonRows(
  scorecard: RustyFranchiseeScorecardResponse,
): ComparisonRow[] {
  const overview = scorecard.overview;
  return [
    {
      label: "Comp %",
      storeValue: formatPct(overview.storeCompPct),
      rankLabel: formatRankPair(overview.compRank),
      peerLabel: `Peer ${formatPct(overview.peerAvgCompPct)}`,
      deltaValue: formatPctPoints(overview.deltaPctPoints),
      deltaTone: toneFromNumber(overview.deltaPctPoints),
    },
    {
      label: "Net Sales",
      storeValue: formatCurrency(overview.storeNetSales),
      rankLabel: formatRankPair(overview.netSalesRank),
      peerLabel: `Peer ${formatCurrency(overview.peerAvgNetSales)}`,
      deltaValue: formatCurrencyDeltaNoPlus(
        overview.storeNetSales,
        overview.peerAvgNetSales,
      ),
      deltaTone: toneFromCurrencyDelta(
        overview.storeNetSales,
        overview.peerAvgNetSales,
      ),
    },
    {
      label: "COGS (Food + Bev)",
      storeValue: formatCurrency(overview.storeInvoiceSpend),
      rankLabel: formatRankPair(overview.invoiceSpendRank),
      peerLabel: `Peer ${formatCurrency(overview.peerAvgInvoiceSpend)}`,
      deltaValue: formatCurrencyDeltaNoPlus(
        overview.storeInvoiceSpend,
        overview.peerAvgInvoiceSpend,
      ),
      deltaTone: toneFromCurrencyDelta(
        overview.storeInvoiceSpend,
        overview.peerAvgInvoiceSpend,
      ),
    },
  ];
}

function renderLoadingSkeleton() {
  return (
    <div
      className="franchisee-scorecard-v2__loading"
      role="status"
      aria-label="Loading franchisee scorecard"
    >
      <div className="franchisee-scorecard-v2__skeleton">
        <div className="franchisee-scorecard-v2__skeleton-header">
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--store" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--subtext" />
        </div>

        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--hero" />
        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--hero-caption" />

        <div className="franchisee-scorecard-v2__skeleton-controls">
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--tabs" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--peer" />
        </div>

        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--banner" />

        <div className="franchisee-scorecard-v2__skeleton-metric-strip">
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--metric" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--metric" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--metric" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--metric" />
        </div>

        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--table" />

        <div className="franchisee-scorecard-v2__skeleton-grid">
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--panel" />
          <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__skeleton-el--panel" />
        </div>
      </div>
    </div>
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
    setSelectedPeriod,
    setSelectedPeerType,
    setSelectedStoreId,
  } = useFranchiseeScorecard();

  const selectedPeerTypeLabel =
    peerTypeOptions.find((peer) => peer.value === selectedPeerType)?.label ??
    "Selected Peer Group";

  const selectedStoreLabel = useMemo(() => {
    const fromOptions = storeOptions.find(
      (storeOption) => storeOption.storeIdNum === selectedStoreId,
    );
    if (fromOptions) return fromOptions.label;
    if (scorecard) {
      return `${scorecard.store.storeName} (#${scorecard.store.storeId})`;
    }
    return "Select Store";
  }, [scorecard, selectedStoreId, storeOptions]);

  const overview = scorecard?.overview ?? null;
  const peerCountLabel =
    overview && overview.peerStoreCount > 0
      ? `${overview.peerStoreCount} store${overview.peerStoreCount === 1 ? "" : "s"}`
      : "N/A";
  const isLaborHoursPeerType = selectedPeerType === "labor_hours_quartile";

  const lyNetSalesTone = overview
    ? toneFromCurrencyDelta(overview.storeNetSales, overview.storeLyNetSales)
    : "muted";
  const lyInvoiceTone = overview
    ? toneFromCurrencyDelta(
        overview.storeInvoiceSpend,
        overview.storeLyInvoiceSpend,
      )
    : "muted";
  const laborVsPeerTone = overview
    ? toneFromNumber(
        overview.storeLaborHours !== null && overview.peerAvgLaborHours !== null
          ? overview.storeLaborHours - overview.peerAvgLaborHours
          : null,
      )
    : "muted";

  const peerRows = scorecard ? buildPeerComparisonRows(scorecard) : [];
  const peerContext = scorecard
    ? buildPeerContext(scorecard, selectedPeerType)
    : { title: "", detail: "" };
  const compDeltaTone = toneFromNumber(overview?.deltaPctPoints ?? null);
  const compDeltaText = compDeltaBadgeText(overview?.deltaPctPoints ?? null);
  const compDeltaArrow =
    compDeltaTone === "positive"
      ? "↗"
      : compDeltaTone === "negative"
        ? "↘"
        : "—";

  const compBars = compGrowthBarWidths(
    overview?.storeCompPct ?? null,
    overview?.peerAvgCompPct ?? null,
  );
  const netSalesBars = relativeBarWidths(
    overview?.storeNetSales ?? null,
    overview?.peerAvgNetSales ?? null,
  );
  const netSalesPeerDeltaPct = netSalesDeltaPctVsPeers(
    overview?.storeNetSales ?? null,
    overview?.peerAvgNetSales ?? null,
  );

  return (
    <Fragment>
      <Seo title="Franchisee Scorecard" />

      <div className="franchisee-scorecard-v2">
        {error ? <Alert variant="danger">{error}</Alert> : null}

        {loadingStores || loadingScorecard ? renderLoadingSkeleton() : null}

        {!loadingStores && storeOptions.length === 0 ? (
          <Alert variant="warning" className="mb-0">
            No selectable Rusty stores found in your Plum checklist.
          </Alert>
        ) : null}

        {!loadingStores && !loadingScorecard && scorecard && overview ? (
          <Fragment>
            <div className="franchisee-scorecard-v2__header">
              <Dropdown>
                <Dropdown.Toggle
                  as={ScorecardDropdownToggle}
                  className="franchisee-scorecard-v2__store-toggle franchisee-scorecard-v2__select-toggle no-caret"
                  id="scorecard-store-toggle"
                >
                  <span className="franchisee-scorecard-v2__select-leading">
                    <i className="ri-store-2-line"></i>
                  </span>
                  <span className="franchisee-scorecard-v2__select-label">
                    {selectedStoreLabel}
                  </span>
                  <i className="ri-arrow-down-s-line franchisee-scorecard-v2__select-chevron"></i>
                </Dropdown.Toggle>
                <Dropdown.Menu
                  className="franchisee-scorecard-v2__store-menu"
                  aria-labelledby="scorecard-store-toggle"
                >
                  {storeOptions.map((storeOption) => (
                    <Dropdown.Item
                      as="button"
                      className={
                        selectedStoreId === storeOption.storeIdNum
                          ? "active"
                          : undefined
                      }
                      key={storeOption.storeIdNum}
                      onClick={() => setSelectedStoreId(storeOption.storeIdNum)}
                    >
                      {storeOption.label}
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown>

              <div className="franchisee-scorecard-v2__subtext">
                As of {formatAsOfDate(selectedDate)} · Franchisee Scorecard
              </div>
            </div>

            <div className="franchisee-scorecard-v2__hero">
              <div className={toneClass(toneFromNumber(overview.storeCompPct))}>
                {formatPct(overview.storeCompPct)}
              </div>
              <div className="franchisee-scorecard-v2__hero-caption">
                <span
                  className={`franchisee-scorecard-v2__hero-arrow ${toneClass(compDeltaTone)}`}
                >
                  {compDeltaArrow}
                </span>{" "}
                <span className={toneClass(compDeltaTone)}>
                  {formatPctPoints(overview.deltaPctPoints)}
                </span>{" "}
                vs peer avg of {formatPct(overview.peerAvgCompPct)}
              </div>
            </div>

            <div className="franchisee-scorecard-v2__controls">
              <div
                className="franchisee-scorecard-v2__period-tabs"
                role="tablist"
              >
                {periodOptions.map((period) => (
                  <Button
                    key={period}
                    variant="light"
                    className={`franchisee-scorecard-v2__period-btn ${selectedPeriod === period ? "is-active" : ""}`}
                    onClick={() => setSelectedPeriod(period)}
                  >
                    {formatPeriodLabel(period)}
                  </Button>
                ))}
              </div>

              <Dropdown>
                <Dropdown.Toggle
                  as={ScorecardDropdownToggle}
                  className="franchisee-scorecard-v2__peer-toggle franchisee-scorecard-v2__select-toggle no-caret"
                  id="scorecard-peer-toggle"
                >
                  <span className="franchisee-scorecard-v2__select-leading">
                    <i className={peerTypeIcon(selectedPeerType)}></i>
                  </span>
                  <span className="franchisee-scorecard-v2__select-label">
                    {selectedPeerTypeLabel}
                  </span>
                  <i className="ri-arrow-down-s-line franchisee-scorecard-v2__select-chevron"></i>
                </Dropdown.Toggle>
                <Dropdown.Menu
                  className="franchisee-scorecard-v2__peer-menu"
                  aria-labelledby="scorecard-peer-toggle"
                >
                  {peerTypeOptions.map((peerTypeOption) => (
                    <Dropdown.Item
                      as="button"
                      className={
                        selectedPeerType === peerTypeOption.value
                          ? "active"
                          : undefined
                      }
                      key={peerTypeOption.value}
                      onClick={() => setSelectedPeerType(peerTypeOption.value)}
                    >
                      {peerTypeOption.label}
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown>
            </div>

            <div className="franchisee-scorecard-v2__peer-banner">
              <div className="franchisee-scorecard-v2__peer-banner-icon-wrap">
                <i className="ri-focus-3-line"></i>
              </div>
              <div className="franchisee-scorecard-v2__peer-banner-text">
                <div className="franchisee-scorecard-v2__peer-banner-title">
                  {peerContext.title}
                </div>
                <div className="franchisee-scorecard-v2__peer-banner-detail">
                  {peerContext.detail}
                </div>
              </div>
            </div>

            <div className="franchisee-scorecard-v2__metric-strip">
              <div className="franchisee-scorecard-v2__metric-cell">
                <div className="franchisee-scorecard-v2__metric-label">
                  Net Sales
                </div>
                <div className="franchisee-scorecard-v2__metric-value">
                  {formatCurrency(overview.storeNetSales)}
                </div>
                <div className="franchisee-scorecard-v2__metric-sub">
                  LY {formatCurrency(overview.storeLyNetSales)} ·{" "}
                  <span className={toneClass(lyNetSalesTone)}>
                    {formatCurrencyDeltaNoPlus(
                      overview.storeNetSales,
                      overview.storeLyNetSales,
                    )}
                  </span>
                </div>
              </div>

              <div className="franchisee-scorecard-v2__metric-cell">
                <div className="franchisee-scorecard-v2__metric-label">
                  vs Peers
                </div>
                <div
                  className={`franchisee-scorecard-v2__metric-value ${toneClass(
                    toneFromNumber(overview.deltaPctPoints),
                  )}`}
                >
                  {formatPctPoints(overview.deltaPctPoints)}
                </div>
                <div className="franchisee-scorecard-v2__metric-sub">
                  across {peerCountLabel}
                </div>
              </div>

              <div className="franchisee-scorecard-v2__metric-cell">
                <div className="franchisee-scorecard-v2__metric-label">
                  {isLaborHoursPeerType ? "Labor Hours" : "COGS (Food + Bev)"}
                </div>
                <div className="franchisee-scorecard-v2__metric-value">
                  {isLaborHoursPeerType
                    ? formatHours(overview.storeLaborHours)
                    : formatCurrency(overview.storeInvoiceSpend)}
                </div>
                <div className="franchisee-scorecard-v2__metric-sub">
                  {isLaborHoursPeerType ? (
                    <Fragment>
                      Peer avg {formatHours(overview.peerAvgLaborHours)} ·{" "}
                      <span className={toneClass(laborVsPeerTone)}>
                        {formatHoursDeltaNoPlus(
                          overview.storeLaborHours,
                          overview.peerAvgLaborHours,
                        )}
                      </span>
                    </Fragment>
                  ) : (
                    <Fragment>
                      LY {formatCurrency(overview.storeLyInvoiceSpend)} ·{" "}
                      <span className={toneClass(lyInvoiceTone)}>
                        {formatCurrencyDeltaNoPlus(
                          overview.storeInvoiceSpend,
                          overview.storeLyInvoiceSpend,
                        )}
                      </span>
                    </Fragment>
                  )}
                </div>
              </div>

              <div className="franchisee-scorecard-v2__metric-cell">
                <div className="franchisee-scorecard-v2__metric-label">
                  Peer Avg Net Sales
                </div>
                <div className="franchisee-scorecard-v2__metric-value">
                  {formatCurrency(overview.peerAvgNetSales)}
                </div>
                <div className="franchisee-scorecard-v2__metric-sub">
                  {isLaborHoursPeerType ? (
                    <Fragment>
                      Peer avg Labor Hours{" "}
                      {formatHours(overview.peerAvgLaborHours)}
                    </Fragment>
                  ) : (
                    <Fragment>
                      Peer avg COGS{" "}
                      {formatCurrency(overview.peerAvgInvoiceSpend)}
                    </Fragment>
                  )}
                </div>
              </div>
            </div>

            <div className="franchisee-scorecard-v2__insights-grid">
              <section className="franchisee-scorecard-v2__insight-card franchisee-scorecard-v2__insight-card--comp">
                <div className="franchisee-scorecard-v2__insight-title">
                  <span className="franchisee-scorecard-v2__insight-dot"></span>
                  Comp Growth vs Peers
                </div>

                <div className="franchisee-scorecard-v2__insight-top">
                  <div
                    className={toneClass(toneFromNumber(overview.storeCompPct))}
                  >
                    {formatPct(overview.storeCompPct)}
                  </div>
                  <span
                    className={`franchisee-scorecard-v2__insight-badge ${toneClass(
                      toneFromNumber(overview.deltaPctPoints),
                    )}`}
                  >
                    {compDeltaText}
                  </span>
                </div>

                <div className="franchisee-scorecard-v2__insight-bars">
                  <div className="franchisee-scorecard-v2__insight-row franchisee-scorecard-v2__insight-row--pct">
                    <span className="franchisee-scorecard-v2__insight-row-label">
                      You
                    </span>
                    <div className="franchisee-scorecard-v2__insight-track">
                      <div
                        className={`franchisee-scorecard-v2__insight-fill franchisee-scorecard-v2__insight-fill--you ${toneClass(
                          toneFromNumber(overview.storeCompPct),
                        )}`}
                        style={{ width: `${compBars.first}%` }}
                      />
                      <span className="franchisee-scorecard-v2__insight-row-value">
                        {formatSignedPct(overview.storeCompPct)}
                      </span>
                    </div>
                  </div>

                  <div className="franchisee-scorecard-v2__insight-row franchisee-scorecard-v2__insight-row--pct">
                    <span className="franchisee-scorecard-v2__insight-row-label">
                      Peers
                    </span>
                    <div className="franchisee-scorecard-v2__insight-track">
                      <div
                        className="franchisee-scorecard-v2__insight-fill franchisee-scorecard-v2__insight-fill--peer"
                        style={{ width: `${compBars.second}%` }}
                      />
                      <span className="franchisee-scorecard-v2__insight-row-value franchisee-scorecard-v2__insight-row-value--peer">
                        {formatSignedPct(overview.peerAvgCompPct)}
                      </span>
                    </div>
                  </div>
                </div>
              </section>

              <section className="franchisee-scorecard-v2__insight-card franchisee-scorecard-v2__insight-card--sales">
                <div className="franchisee-scorecard-v2__insight-title">
                  <span className="franchisee-scorecard-v2__insight-dot"></span>
                  Net Sales vs Peers
                </div>

                <div className="franchisee-scorecard-v2__insight-top">
                  <div>{formatCurrency(overview.storeNetSales)}</div>
                  <span
                    className={`franchisee-scorecard-v2__insight-badge ${toneClass(
                      toneFromNumber(netSalesPeerDeltaPct),
                    )}`}
                  >
                    {netSalesDeltaBadgeText(
                      overview.storeNetSales,
                      overview.peerAvgNetSales,
                    )}
                  </span>
                </div>

                <div className="franchisee-scorecard-v2__insight-bars">
                  <div className="franchisee-scorecard-v2__insight-row franchisee-scorecard-v2__insight-row--currency">
                    <span className="franchisee-scorecard-v2__insight-row-label">
                      You
                    </span>
                    <div className="franchisee-scorecard-v2__insight-track">
                      <div
                        className="franchisee-scorecard-v2__insight-fill franchisee-scorecard-v2__insight-fill--sales-you"
                        style={{ width: `${netSalesBars.first}%` }}
                      />
                      <span className="franchisee-scorecard-v2__insight-row-value franchisee-scorecard-v2__insight-row-value--currency">
                        {formatCurrency(overview.storeNetSales)}
                      </span>
                    </div>
                  </div>

                  <div className="franchisee-scorecard-v2__insight-row franchisee-scorecard-v2__insight-row--currency">
                    <span className="franchisee-scorecard-v2__insight-row-label">
                      Peers
                    </span>
                    <div className="franchisee-scorecard-v2__insight-track">
                      <div
                        className="franchisee-scorecard-v2__insight-fill franchisee-scorecard-v2__insight-fill--peer"
                        style={{ width: `${netSalesBars.second}%` }}
                      />
                      <span className="franchisee-scorecard-v2__insight-row-value franchisee-scorecard-v2__insight-row-value--currency franchisee-scorecard-v2__insight-row-value--peer">
                        {formatCurrency(overview.peerAvgNetSales)}
                      </span>
                    </div>
                  </div>
                </div>
              </section>
            </div>

            <section className="franchisee-scorecard-v2__all-periods">
              <h3>All Periods</h3>
              {renderAllPeriodsTable(
                scorecard,
                selectedPeriod,
                selectedPeerType,
              )}
            </section>

            <div className="franchisee-scorecard-v2__bottom-grid">
              <section className="franchisee-scorecard-v2__panel">
                <h4>vs Last Year</h4>

                <div className="franchisee-scorecard-v2__compare-row">
                  <div>
                    <div className="franchisee-scorecard-v2__compare-label">
                      Net Sales
                    </div>
                    <div className="franchisee-scorecard-v2__compare-store-value">
                      {formatCurrency(overview.storeNetSales)}
                    </div>
                  </div>
                  <div className="franchisee-scorecard-v2__compare-right">
                    <div className="franchisee-scorecard-v2__compare-peer-label">
                      LY {formatCurrency(overview.storeLyNetSales)}
                    </div>
                    <div className={toneClass(lyNetSalesTone)}>
                      {formatCurrencyDeltaNoPlus(
                        overview.storeNetSales,
                        overview.storeLyNetSales,
                      )}
                    </div>
                  </div>
                </div>

                <div className="franchisee-scorecard-v2__compare-row">
                  <div>
                    <div className="franchisee-scorecard-v2__compare-label">
                      COGS (Food + Bev)
                    </div>
                    <div className="franchisee-scorecard-v2__compare-store-value">
                      {formatCurrency(overview.storeInvoiceSpend)}
                    </div>
                  </div>
                  <div className="franchisee-scorecard-v2__compare-right">
                    <div className="franchisee-scorecard-v2__compare-peer-label">
                      LY {formatCurrency(overview.storeLyInvoiceSpend)}
                    </div>
                    <div className={toneClass(lyInvoiceTone)}>
                      {formatCurrencyDeltaNoPlus(
                        overview.storeInvoiceSpend,
                        overview.storeLyInvoiceSpend,
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="franchisee-scorecard-v2__panel">
                <h4>vs Peer Group</h4>
                <div className="franchisee-scorecard-v2__panel-subtitle">
                  {peerCountLabel} · {selectedPeerTypeLabel}
                </div>

                {peerRows.map((row) => (
                  <div
                    className="franchisee-scorecard-v2__compare-row"
                    key={row.label}
                  >
                    <div>
                      <div className="franchisee-scorecard-v2__compare-label">
                        {row.label}
                      </div>
                      <div className="franchisee-scorecard-v2__compare-store-value">
                        {row.storeValue}
                      </div>
                      <div className="franchisee-scorecard-v2__compare-rank">
                        {row.rankLabel}
                      </div>
                    </div>
                    <div className="franchisee-scorecard-v2__compare-right">
                      <div className="franchisee-scorecard-v2__compare-peer-label">
                        {row.peerLabel}
                      </div>
                      <div className={toneClass(row.deltaTone)}>
                        {row.deltaValue}
                      </div>
                    </div>
                  </div>
                ))}
              </section>
            </div>
          </Fragment>
        ) : null}
      </div>
    </Fragment>
  );
}
