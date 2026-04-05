import React, { Fragment, useMemo } from "react";
import { Alert, Button, Dropdown } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import type {
  RustyFranchiseeScorecardResponse,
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

function formatSqft(value: number | null): string {
  if (value === null) return "N/A";
  return `${Math.round(value).toLocaleString("en-US")} sq ft`;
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
    case "invoice_quartile":
      return "ri-file-list-3-line";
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

  if (peerType === "invoice_quartile") {
    return {
      title: "Matched by Invoice Spend",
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
) {
  return (
    <div className="franchisee-scorecard-v2__table-shell">
      <table
        className="franchisee-scorecard-v2__table"
        aria-label="All Periods"
      >
        <thead>
          <tr>
            <th>Period</th>
            <th>Comp %</th>
            <th>Peer Avg</th>
            <th>Delta</th>
            <th>Net Sales</th>
            <th>Invoice</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {scorecard.byPeriod.map((row) => {
            const rowStatus = statusMeta(row.status);
            const rowClass =
              row.period === selectedPeriod
                ? "franchisee-scorecard-v2__table-row franchisee-scorecard-v2__table-row--active"
                : "franchisee-scorecard-v2__table-row";
            return (
              <tr className={rowClass} key={row.period}>
                <td>{row.period}</td>
                <td className={toneClass(toneFromNumber(row.storeCompPct))}>
                  {formatPct(row.storeCompPct)}
                </td>
                <td>{formatPct(row.peerAvgCompPct)}</td>
                <td className={toneClass(toneFromNumber(row.deltaPctPoints))}>
                  {formatPctPoints(row.deltaPctPoints)}
                </td>
                <td>{formatCurrency(row.storeNetSales)}</td>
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
      peerLabel: `Peer ${formatPct(overview.peerAvgCompPct)}`,
      deltaValue: formatPctPoints(overview.deltaPctPoints),
      deltaTone: toneFromNumber(overview.deltaPctPoints),
    },
    {
      label: "Net Sales",
      storeValue: formatCurrency(overview.storeNetSales),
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
      label: "Invoice Spend",
      storeValue: formatCurrency(overview.storeInvoiceSpend),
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

  const lyNetSalesTone = overview
    ? toneFromCurrencyDelta(overview.storeNetSales, overview.storeLyNetSales)
    : "muted";
  const lyInvoiceTone = overview
    ? toneFromCurrencyDelta(
        overview.storeInvoiceSpend,
        overview.storeLyInvoiceSpend,
      )
    : "muted";

  const peerRows = scorecard ? buildPeerComparisonRows(scorecard) : [];
  const peerContext = scorecard
    ? buildPeerContext(scorecard, selectedPeerType)
    : { title: "", detail: "" };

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
                <span className="franchisee-scorecard-v2__hero-arrow">↗</span>{" "}
                {formatPctPoints(overview.deltaPctPoints)} vs peer avg of{" "}
                {formatPct(overview.peerAvgCompPct)}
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
                    {period}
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
                  Invoice Spend
                </div>
                <div className="franchisee-scorecard-v2__metric-value">
                  {formatCurrency(overview.storeInvoiceSpend)}
                </div>
                <div className="franchisee-scorecard-v2__metric-sub">
                  LY {formatCurrency(overview.storeLyInvoiceSpend)} ·{" "}
                  <span className={toneClass(lyInvoiceTone)}>
                    {formatCurrencyDeltaNoPlus(
                      overview.storeInvoiceSpend,
                      overview.storeLyInvoiceSpend,
                    )}
                  </span>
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
                  Peer avg invoice{" "}
                  {formatCurrency(overview.peerAvgInvoiceSpend)}
                </div>
              </div>
            </div>

            <section className="franchisee-scorecard-v2__all-periods">
              <h3>All Periods</h3>
              {renderAllPeriodsTable(scorecard, selectedPeriod)}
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
                      Invoice Spend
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
