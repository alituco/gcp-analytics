import React, { Fragment, useMemo } from "react";
import {
  Alert,
  Badge,
  Button,
  Dropdown,
  OverlayTrigger,
  Tooltip,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import type {
  MetricReliability,
  MetricReliabilityStatus,
} from "../../dataQuality/types";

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

function formatPct(value: number | null): string {
  if (value === null) return "N/A";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

function formatShortDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(parsed);
}

function formatPeriodDateRangeSubtitle(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
): string {
  if (!startDate || !endDate) return "";
  if (startDate === endDate) return formatShortDate(startDate);
  return `${formatShortDate(startDate)} - ${formatShortDate(endDate)}`;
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

function purchasesPctOfNetSales(
  purchasesValue: number | null,
  netSalesValue: number | null,
): number | null {
  if (
    purchasesValue === null ||
    netSalesValue === null ||
    !Number.isFinite(purchasesValue) ||
    !Number.isFinite(netSalesValue) ||
    netSalesValue <= 0
  ) {
    return null;
  }
  return (purchasesValue / netSalesValue) * 100;
}

function reliabilityStatus(
  reliability: MetricReliability | undefined,
): MetricReliabilityStatus | null {
  return reliability?.qualityStatus ?? reliability?.status ?? null;
}

function reliabilityLabel(reliability: MetricReliability | undefined): string {
  switch (reliabilityStatus(reliability)) {
    case "complete":
      return "Complete";
    case "partial":
      return "Partial";
    case "insufficient":
      return "Insufficient";
    case "missing":
      return "Missing";
    case "stale":
      return "Stale";
    case "suspect_zero":
      return "Suspect zero";
    case "not_connected":
      return "Not connected";
    case "not_supported":
      return "Not supported";
    case "not_applicable":
      return "Not applicable";
    case "unverified":
      return "Unverified";
    default:
      return "Not evaluated";
  }
}

function reliabilityVariant(
  reliability: MetricReliability | undefined,
): "success" | "warning" | "danger" | "secondary" {
  const status = reliabilityStatus(reliability);
  if (status === "complete") return "success";
  if (status === "partial" || status === "stale") return "warning";
  if (
    status === "insufficient" ||
    status === "missing" ||
    status === "suspect_zero"
  ) {
    return "danger";
  }
  return "secondary";
}

function reliabilityCoverage(reliability: MetricReliability): string {
  if (reliability.expectedUnits <= 0) return "No expected units";
  return `${reliability.validUnits}/${reliability.expectedUnits} valid (${formatPctUnsigned(
    reliability.coveragePct,
  )})`;
}

function ReliabilityInline({
  reliability,
  peerCount,
}: {
  reliability: MetricReliability | undefined;
  peerCount?: number;
}) {
  if (!reliability) return null;
  return (
    <small className="d-block text-muted mt-1">
      {reliabilityLabel(reliability)} · {reliabilityCoverage(reliability)}
      {reliability.finalityStatus === "final" ? " · Final" : " · Provisional"}
      {peerCount !== undefined ? ` · ${peerCount} peers` : ""}
    </small>
  );
}

function displayInvoicePurchases(
  row: RustyFranchiseeScorecardResponse["overview"],
): number | null {
  const value = row.storeInvoicePurchases ?? row.storeInvoiceSpend;
  return row.invoicePurchasesReliability?.officialEligible === false
    ? null
    : value;
}

function displayPeerInvoicePurchases(
  row: RustyFranchiseeScorecardResponse["overview"],
): number | null {
  const value = row.peerAvgInvoicePurchases ?? row.peerAvgInvoiceSpend;
  return row.invoicePurchasesReliability?.benchmarkEligible === false ||
    row.invoicePurchasesPeerBenchmarkAvailable === false
    ? null
    : value;
}

function formatCurrency(value: number | null): string {
  if (value === null) return "N/A";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatCurrencyCompact(value: number | null): string {
  if (value === null) return "N/A";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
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

function formatRank(rank: number | null, count: number): string {
  if (rank === null || count <= 0) return "Rank N/A";
  return `Rank #${rank}/${count}`;
}

function formatRankPair(rank: ScorecardMetricRank): string {
  return `${formatRank(rank.totalRank, rank.totalCount)} total · ${formatRank(rank.cohortRank, rank.cohortCount)} cohort`;
}

function formatNumber(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return "N/A";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(digits);
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function scoreRangePct(
  score: number | null,
  min: number | null,
  max: number | null,
): number {
  if (
    score === null ||
    min === null ||
    max === null ||
    !Number.isFinite(score) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    max <= min
  ) {
    return 0;
  }
  return clampPct(((score - min) / (max - min)) * 100);
}

function starsFromRating(rating: number | null): string {
  if (rating === null || !Number.isFinite(rating) || rating <= 0)
    return "☆☆☆☆☆";
  const full = Math.max(0, Math.min(5, Math.floor(rating)));
  const empty = 5 - full;
  return `${"★".repeat(full)}${"☆".repeat(empty)}`;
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

function toneFromNumberLowerIsBetter(value: number | null): Tone {
  if (value === null) return "muted";
  if (value < 0) return "positive";
  if (value > 0) return "negative";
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

function benchmarkScale(
  storeValue: number | null,
  medianValue: number | null,
  rangeMin: number | null,
  rangeMax: number | null,
): {
  min: number;
  max: number;
  storeOffsetPct: number;
  medianOffsetPct: number;
} {
  const EDGE_PADDING_PCT = 8;
  const hasFiniteRangeBounds =
    rangeMin !== null &&
    rangeMax !== null &&
    Number.isFinite(rangeMin) &&
    Number.isFinite(rangeMax);
  let min = hasFiniteRangeBounds ? rangeMin : 0;
  let max = hasFiniteRangeBounds ? rangeMax : 100;

  if (!hasFiniteRangeBounds) {
    const values = [storeValue, medianValue].filter(
      (value): value is number => value !== null && Number.isFinite(value),
    );
    if (values.length > 0) {
      min = Math.min(...values);
      max = Math.max(...values);
    }
  }

  if (max <= min) {
    const center = Number.isFinite(min) ? min : 0;
    const pad = Math.max(Math.abs(center) * 0.2, 1);
    min = center - pad;
    max = center + pad;
  }

  const toOffset = (value: number | null): number => {
    if (value === null || !Number.isFinite(value) || max <= min) return 50;
    const pct = ((value - min) / (max - min)) * 100;
    return Math.max(EDGE_PADDING_PCT, Math.min(100 - EDGE_PADDING_PCT, pct));
  };

  return {
    min,
    max,
    storeOffsetPct: toOffset(storeValue),
    medianOffsetPct: toOffset(medianValue),
  };
}

function cohortChipLabel(peerType: ScorecardPeerType): string {
  switch (peerType) {
    case "system_avg":
      return "System Avg";
    case "all_comp":
      return "Comp Stores";
    case "similar_sqft":
      return "Similar Sqft";
    case "net_sales_quartile":
      return "Top Quartile Sales";
    case "labor_hours_quartile":
      return "Labor Hours";
    case "cogs_quartile":
      return "Purchases Quartile";
    case "invoice_quartile":
      return "Purchases Quartile";
    default:
      return "Peer Group";
  }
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
              <th>Food &amp; Bev Purchases</th>
              <th>Peer Avg Purchases</th>
              <th>Purchases Delta</th>
              <th>Purchases % Net Sales</th>
              <th>Peer Purchases % Net Sales</th>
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
              <th>Food &amp; Bev Purchases</th>
              <th>Sales Status</th>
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
            const storePurchases = displayInvoicePurchases(row);
            const peerPurchases = displayPeerInvoicePurchases(row);
            const storeCogsPct = purchasesPctOfNetSales(
              storePurchases,
              row.storeNetSales,
            );
            const peerCogsPct = purchasesPctOfNetSales(
              peerPurchases,
              row.peerAvgNetSales,
            );
            const storeLaborPct =
              row.laborReliability?.officialEligible === false
                ? null
                : row.storeLaborPct;
            const peerLaborPct =
              row.laborReliability?.benchmarkEligible === false ||
              row.laborPeerBenchmarkAvailable === false
                ? null
                : row.peerAvgLaborPct;
            return (
              <tr className={rowClass} key={row.period}>
                {cogsCenteredTable ? (
                  <Fragment>
                    <td>{formatPeriodLabel(row.period)}</td>
                    <td>
                      {formatCurrency(storePurchases)}
                      <ReliabilityInline
                        reliability={row.invoicePurchasesReliability}
                        peerCount={row.invoicePurchasesPeerStoreCount}
                      />
                    </td>
                    <td>{formatCurrency(peerPurchases)}</td>
                    <td
                      className={toneClass(
                        toneFromCurrencyDelta(storePurchases, peerPurchases),
                      )}
                    >
                      {formatCurrencyDeltaNoPlus(storePurchases, peerPurchases)}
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
                    <td>
                      {formatPctUnsigned(storeLaborPct)}
                      <ReliabilityInline
                        reliability={row.laborReliability}
                        peerCount={row.laborPeerStoreCount}
                      />
                    </td>
                    <td>{formatPctUnsigned(peerLaborPct)}</td>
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
                    <td>
                      {formatPctUnsigned(storeLaborPct)}
                      <ReliabilityInline
                        reliability={row.laborReliability}
                        peerCount={row.laborPeerStoreCount}
                      />
                    </td>
                    <td>{formatPctUnsigned(peerLaborPct)}</td>
                    <td>
                      {formatCurrency(storePurchases)}
                      <ReliabilityInline
                        reliability={row.invoicePurchasesReliability}
                        peerCount={row.invoicePurchasesPeerStoreCount}
                      />
                    </td>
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
      label: "Food & Beverage Purchases",
      storeValue: formatCurrency(displayInvoicePurchases(overview)),
      rankLabel:
        overview.invoicePurchasesReliability?.rankEligible === false ||
        overview.invoicePurchasesPeerBenchmarkAvailable === false
          ? "N/A"
          : formatRankPair(
              overview.invoicePurchasesRank ?? overview.invoiceSpendRank,
            ),
      peerLabel: `Peer ${formatCurrency(displayPeerInvoicePurchases(overview))}`,
      deltaValue: formatCurrencyDeltaNoPlus(
        displayInvoicePurchases(overview),
        displayPeerInvoicePurchases(overview),
      ),
      deltaTone: toneFromCurrencyDelta(
        displayInvoicePurchases(overview),
        displayPeerInvoicePurchases(overview),
      ),
    },
  ];
}

export default function FranchiseeScorecardDashboard() {
  const {
    selectedPeriod,
    selectedPeerType,
    peerTypeOptions,
    storeOptions,
    selectedStoreId,
    scorecard,
    loadingStores,
    loadingScorecard,
    loadingScorecardMode,
    error,
    periodOptions,
    setSelectedPeriod,
    setSelectedPeerType,
    setSelectedStoreId,
  } = useFranchiseeScorecard();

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

  const cohortButtons = useMemo(() => {
    const priority: ScorecardPeerType[] = [
      "all_comp",
      "similar_sqft",
      "net_sales_quartile",
      "labor_hours_quartile",
      "cogs_quartile",
      "invoice_quartile",
    ];
    const available = new Set(peerTypeOptions.map((option) => option.value));
    const ordered = priority.filter((value) => available.has(value));
    return ordered.map((value) => ({
      value,
      label: cohortChipLabel(value),
    }));
  }, [peerTypeOptions]);
  const periodDateSubtitle = useMemo(() => {
    const map = new Map<ScorecardPeriod, string>();
    for (const row of scorecard?.byPeriod ?? []) {
      map.set(
        row.period,
        formatPeriodDateRangeSubtitle(row.startDate, row.endDate),
      );
    }
    return map;
  }, [scorecard?.byPeriod]);

  const storeInvoicePurchases = overview
    ? displayInvoicePurchases(overview)
    : null;
  const peerInvoicePurchases = overview
    ? displayPeerInvoicePurchases(overview)
    : null;
  const storeCogsPct = purchasesPctOfNetSales(
    storeInvoicePurchases,
    overview?.storeNetSales ?? null,
  );
  const storeCompPct = overview?.storeCompPct ?? null;
  const peerCogsPct = purchasesPctOfNetSales(
    peerInvoicePurchases,
    overview?.peerAvgNetSales ?? null,
  );
  const compMedian = overview?.compMedian ?? null;
  const netSalesMedian = overview?.netSalesMedian ?? null;
  const cogsPctMedian =
    overview?.invoicePurchasesPctMedian ?? overview?.cogsPctMedian ?? null;
  const laborPctMedian = overview?.laborPctMedian ?? null;
  const storeNetSales = overview?.storeNetSales ?? null;
  const storeLaborPct =
    overview?.laborReliability?.officialEligible === false
      ? null
      : (overview?.storeLaborPct ?? null);
  const laborPeerBenchmarkAvailable =
    overview?.laborReliability?.benchmarkEligible !== false &&
    overview?.laborPeerBenchmarkAvailable !== false;
  const invoicePeerBenchmarkAvailable =
    overview?.invoicePurchasesReliability?.benchmarkEligible !== false &&
    overview?.invoicePurchasesPeerBenchmarkAvailable !== false;
  const peerLaborPct = !laborPeerBenchmarkAvailable
    ? null
    : (overview?.peerAvgLaborPct ?? null);
  const netSalesDeltaTone = toneFromCurrencyDelta(
    storeNetSales,
    overview?.peerAvgNetSales ?? null,
  );
  const cogsDeltaTone = toneFromNumber(
    storeCogsPct !== null && peerCogsPct !== null
      ? storeCogsPct - peerCogsPct
      : null,
  );
  const cogsDeltaPctPoints =
    storeCogsPct !== null && peerCogsPct !== null
      ? storeCogsPct - peerCogsPct
      : null;
  const laborDeltaTone = toneFromNumber(
    storeLaborPct !== null && peerLaborPct !== null
      ? storeLaborPct - peerLaborPct
      : null,
  );
  const laborDeltaPctPoints =
    storeLaborPct !== null && peerLaborPct !== null
      ? storeLaborPct - peerLaborPct
      : null;
  const cogsCardDeltaTone = toneFromNumberLowerIsBetter(cogsDeltaPctPoints);
  const laborCardDeltaTone = toneFromNumberLowerIsBetter(laborDeltaPctPoints);
  const guestSatisfaction = scorecard?.guestSatisfaction ?? null;
  const momosScore = guestSatisfaction?.momosScore ?? null;
  const momosScoreMin = guestSatisfaction?.momosScoreMin ?? null;
  const momosScoreMax = guestSatisfaction?.momosScoreMax ?? null;
  const googleReviewsAvg = guestSatisfaction?.googleReviewsAvg ?? null;
  const negativeMentions = guestSatisfaction?.negativeMentions ?? 0;
  const surveyResponses = guestSatisfaction?.surveyResponses ?? 0;
  const cateringOffPremise = scorecard?.cateringOffPremise ?? null;
  const cateringSalesPct = cateringOffPremise?.cateringSalesPct ?? null;
  const onlineOrdersPct = cateringOffPremise?.onlineOrdersPct ?? null;
  const inStoreOrdersPct = cateringOffPremise?.inStoreOrdersPct ?? null;
  const cateringSalesWidth = clampPct(cateringSalesPct ?? 0);
  const onlineOrdersWidth = clampPct(onlineOrdersPct ?? 0);
  const inStoreOrdersWidth = clampPct(inStoreOrdersPct ?? 0);

  const benchmarkRows = [
    {
      id: "comp_growth",
      label: "Comp Growth",
      storeValue: storeCompPct,
      medianValue: compMedian,
      rangeMin: overview?.compMin ?? null,
      rangeMax: overview?.compMax ?? null,
      formatValue: formatPctUnsigned,
      gradientDirection: "higher_better",
      storeTone: toneFromNumber(
        storeCompPct !== null && compMedian !== null
          ? storeCompPct - compMedian
          : null,
      ),
    },
    {
      id: "net_sales",
      label: "Net Sales",
      storeValue: storeNetSales,
      medianValue: netSalesMedian,
      rangeMin: overview?.netSalesMin ?? null,
      rangeMax: overview?.netSalesMax ?? null,
      formatValue: formatCurrencyCompact,
      gradientDirection: "higher_better",
      storeTone: toneFromNumber(
        storeNetSales !== null && netSalesMedian !== null
          ? storeNetSales - netSalesMedian
          : null,
      ),
    },
    {
      id: "invoice_purchases_pct",
      label: "Purchases %",
      storeValue: !invoicePeerBenchmarkAvailable ? null : storeCogsPct,
      medianValue: !invoicePeerBenchmarkAvailable ? null : cogsPctMedian,
      rangeMin: !invoicePeerBenchmarkAvailable
        ? null
        : (overview?.invoicePurchasesPctMin ?? overview?.cogsPctMin ?? null),
      rangeMax: !invoicePeerBenchmarkAvailable
        ? null
        : (overview?.invoicePurchasesPctMax ?? overview?.cogsPctMax ?? null),
      formatValue: formatPctUnsigned,
      gradientDirection: "lower_better",
      storeTone: toneFromNumberLowerIsBetter(
        storeCogsPct !== null && cogsPctMedian !== null
          ? storeCogsPct - cogsPctMedian
          : null,
      ),
    },
    {
      id: "labor_pct",
      label: "Labor %",
      storeValue: !laborPeerBenchmarkAvailable ? null : storeLaborPct,
      medianValue: !laborPeerBenchmarkAvailable ? null : laborPctMedian,
      rangeMin: !laborPeerBenchmarkAvailable
        ? null
        : (overview?.laborPctMin ?? null),
      rangeMax: !laborPeerBenchmarkAvailable
        ? null
        : (overview?.laborPctMax ?? null),
      formatValue: formatPctUnsigned,
      gradientDirection: "lower_better",
      storeTone: toneFromNumberLowerIsBetter(
        storeLaborPct !== null && laborPctMedian !== null
          ? storeLaborPct - laborPctMedian
          : null,
      ),
    },
  ] as const;
  const showTopSectionLoading =
    loadingScorecard && loadingScorecardMode === "full";
  const showBenchmarkLoading = loadingScorecard;
  const reliabilitySignals = overview
    ? [
        {
          label: "Labor",
          reliability: overview.laborReliability,
          peerCount: overview.laborPeerStoreCount,
          peerBenchmarkAvailable: overview.laborPeerBenchmarkAvailable,
        },
        {
          label: "Invoice purchases",
          reliability: overview.invoicePurchasesReliability,
          peerCount: overview.invoicePurchasesPeerStoreCount,
          peerBenchmarkAvailable:
            overview.invoicePurchasesPeerBenchmarkAvailable,
        },
      ].filter(
        (
          signal,
        ): signal is {
          label: string;
          reliability: MetricReliability;
          peerCount: number | undefined;
          peerBenchmarkAvailable: boolean | undefined;
        } => signal.reliability !== undefined,
      )
    : [];
  const hasReliabilityWarning = reliabilitySignals.some(
    ({ reliability, peerBenchmarkAvailable }) =>
      reliabilityStatus(reliability) !== "complete" ||
      !reliability.officialEligible ||
      !reliability.benchmarkEligible ||
      peerBenchmarkAvailable === false,
  );

  return (
    <Fragment>
      <Seo title="Franchisee Scorecard" />

      <div className="franchisee-scorecard-v2">
        {error ? <Alert variant="danger">{error}</Alert> : null}

        {!loadingStores && storeOptions.length === 0 ? (
          <Alert variant="warning" className="mb-0">
            No selectable Rusty stores found in your Plum checklist.
          </Alert>
        ) : null}

        {!loadingStores && storeOptions.length > 0 ? (
          <Fragment>
            <div className="franchisee-scorecard-v2__top-tabs">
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
                    <span className="franchisee-scorecard-v2__period-btn-main">
                      {formatPeriodLabel(period)}
                    </span>
                    <span className="franchisee-scorecard-v2__period-btn-sub">
                      {periodDateSubtitle.get(period) ?? ""}
                    </span>
                  </Button>
                ))}
              </div>
            </div>

            <div className="franchisee-scorecard-v2__store-row">
              <Dropdown>
                <Dropdown.Toggle
                  as={ScorecardDropdownToggle}
                  className="franchisee-scorecard-v2__store-toggle franchisee-scorecard-v2__select-toggle no-caret"
                  id="scorecard-store-toggle"
                >
                  <span className="franchisee-scorecard-v2__select-leading">
                    <i className="ri-search-line"></i>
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
            </div>

            <OverlayTrigger
              placement="top"
              overlay={
                <Tooltip id="scorecard-claude-ranking-tooltip">
                  In development.
                </Tooltip>
              }
            >
              <span
                className="franchisee-scorecard-v2__copilot-tooltip-target"
                tabIndex={0}
                aria-label="Ask Claude about this store's ranking. In development."
              >
                <button
                  type="button"
                  className="franchisee-scorecard-v2__copilot-tab"
                  aria-label="Ask Claude about this store ranking. In development."
                  disabled
                >
                  <i className="ri-lock-line" aria-hidden="true"></i>
                  <span>Ask Claude about this store&apos;s ranking...</span>
                </button>
              </span>
            </OverlayTrigger>

            {reliabilitySignals.length > 0 ? (
              <Alert
                variant={hasReliabilityWarning ? "warning" : "success"}
                className="mb-3"
              >
                <div className="fw-semibold mb-2">
                  Metric reliability for {formatPeriodLabel(selectedPeriod)}
                </div>
                <div className="d-flex flex-wrap gap-3 fs-12">
                  {reliabilitySignals.map(
                    ({
                      label,
                      reliability,
                      peerCount,
                      peerBenchmarkAvailable,
                    }) => (
                      <div key={label}>
                        <Badge
                          bg={reliabilityVariant(reliability)}
                          className="me-2"
                        >
                          {reliabilityLabel(reliability)}
                        </Badge>
                        <strong>{label}</strong>:{" "}
                        {reliabilityCoverage(reliability)}
                        {reliability.finalityStatus === "provisional"
                          ? " · provisional"
                          : " · final"}
                        {reliability.valueState === "verified_zero"
                          ? " · verified zero"
                          : reliability.valueState === "unverified_zero"
                            ? " · unverified zero"
                            : ""}
                        {reliability.freshThroughDate
                          ? ` · through ${formatShortDate(reliability.freshThroughDate)}`
                          : ""}
                        {peerCount !== undefined
                          ? ` · ${peerCount} eligible peers`
                          : ""}
                        {!reliability.benchmarkEligible ||
                        peerBenchmarkAvailable === false
                          ? " · peer benchmark withheld"
                          : ""}
                        {reliability.reason ? ` · ${reliability.reason}` : ""}
                      </div>
                    ),
                  )}
                </div>
              </Alert>
            ) : null}

            {overview !== null && !showTopSectionLoading ? (
              <Fragment>
                <div className="franchisee-scorecard-v2__kpi-grid">
                  <article className="franchisee-scorecard-v2__kpi-card">
                    <div className="franchisee-scorecard-v2__kpi-label">
                      Comp Growth
                    </div>
                    <div
                      className={`franchisee-scorecard-v2__kpi-value ${toneClass(
                        toneFromNumber(overview.storeCompPct),
                      )}`}
                    >
                      {formatPctUnsigned(overview.storeCompPct)}
                    </div>
                    <div className="franchisee-scorecard-v2__kpi-meta">
                      <span className="franchisee-scorecard-v2__kpi-chip">
                        <span
                          className={`franchisee-scorecard-v2__kpi-chip-value ${toneClass(
                            toneFromNumber(overview.deltaPctPoints),
                          )}`}
                        >
                          {formatPctPoints(overview.deltaPctPoints)}
                        </span>
                        <span className="franchisee-scorecard-v2__kpi-chip-suffix">
                          vs. System Median
                        </span>
                      </span>
                    </div>
                  </article>

                  <article className="franchisee-scorecard-v2__kpi-card">
                    <div className="franchisee-scorecard-v2__kpi-label">
                      Net Sales
                    </div>
                    <div className="franchisee-scorecard-v2__kpi-value">
                      {formatCurrencyCompact(overview.storeNetSales)}
                    </div>
                    <div className="franchisee-scorecard-v2__kpi-meta">
                      <span className="franchisee-scorecard-v2__kpi-chip">
                        <span
                          className={`franchisee-scorecard-v2__kpi-chip-value ${toneClass(
                            netSalesDeltaTone,
                          )}`}
                        >
                          {formatCurrencyDeltaNoPlus(
                            overview.storeNetSales,
                            overview.peerAvgNetSales,
                          )}
                        </span>
                        <span className="franchisee-scorecard-v2__kpi-chip-suffix">
                          vs. System Median
                        </span>
                      </span>
                    </div>
                  </article>

                  <article className="franchisee-scorecard-v2__kpi-card">
                    <div className="franchisee-scorecard-v2__kpi-label">
                      Purchases % of Sales
                    </div>
                    <div
                      className={`franchisee-scorecard-v2__kpi-value ${toneClass(
                        cogsCardDeltaTone,
                      )}`}
                    >
                      {formatPctUnsigned(storeCogsPct)}
                    </div>
                    <div className="franchisee-scorecard-v2__kpi-meta">
                      <span className="franchisee-scorecard-v2__kpi-chip">
                        <span
                          className={`franchisee-scorecard-v2__kpi-chip-value ${toneClass(
                            cogsCardDeltaTone,
                          )}`}
                        >
                          {!invoicePeerBenchmarkAvailable
                            ? "Benchmark withheld"
                            : formatPctPoints(cogsDeltaPctPoints)}
                        </span>
                        <span className="franchisee-scorecard-v2__kpi-chip-suffix">
                          {!invoicePeerBenchmarkAvailable
                            ? overview.invoicePurchasesReliability
                              ? reliabilityCoverage(
                                  overview.invoicePurchasesReliability,
                                )
                              : "Insufficient eligible peers"
                            : `vs. System Median · ${
                                overview.invoicePurchasesPeerStoreCount ??
                                overview.peerStoreCount
                              } peers`}
                        </span>
                      </span>
                    </div>
                  </article>

                  <article className="franchisee-scorecard-v2__kpi-card">
                    <div className="franchisee-scorecard-v2__kpi-label">
                      Labor %
                    </div>
                    <div
                      className={`franchisee-scorecard-v2__kpi-value ${toneClass(
                        laborCardDeltaTone,
                      )}`}
                    >
                      {formatPctUnsigned(storeLaborPct)}
                    </div>
                    <div className="franchisee-scorecard-v2__kpi-meta">
                      <span className="franchisee-scorecard-v2__kpi-chip">
                        <span
                          className={`franchisee-scorecard-v2__kpi-chip-value ${toneClass(
                            laborCardDeltaTone,
                          )}`}
                        >
                          {!laborPeerBenchmarkAvailable
                            ? "Benchmark withheld"
                            : formatPctPoints(laborDeltaPctPoints)}
                        </span>
                        <span className="franchisee-scorecard-v2__kpi-chip-suffix">
                          {!laborPeerBenchmarkAvailable
                            ? overview.laborReliability
                              ? reliabilityCoverage(overview.laborReliability)
                              : "Insufficient eligible peers"
                            : `vs. System Median · ${
                                overview.laborPeerStoreCount ??
                                overview.peerStoreCount
                              } peers`}
                        </span>
                      </span>
                    </div>
                  </article>
                </div>

                <div className="franchisee-scorecard-v2__feature-grid">
                  <section className="franchisee-scorecard-v2__feature-card franchisee-scorecard-v2__feature-card--catering">
                    <div className="franchisee-scorecard-v2__catering-glow"></div>
                    <div className="franchisee-scorecard-v2__catering-shell">
                      <div className="franchisee-scorecard-v2__catering-header">
                        <i
                          className="ri-shopping-bag-line franchisee-scorecard-v2__catering-header-icon"
                          aria-hidden="true"
                        ></i>
                        <span className="franchisee-scorecard-v2__catering-header-title">
                          Catering & Off-Premise
                        </span>
                      </div>

                      <div className="franchisee-scorecard-v2__catering-body">
                        <div className="franchisee-scorecard-v2__catering-sales-block">
                          <div className="franchisee-scorecard-v2__catering-sales-row">
                            <span className="franchisee-scorecard-v2__catering-sales-label">
                              Catering Sales
                            </span>
                            <span className="franchisee-scorecard-v2__catering-sales-value">
                              {formatPctUnsigned(cateringSalesPct)}
                            </span>
                          </div>

                          <div className="franchisee-scorecard-v2__catering-sales-track">
                            <span
                              className="franchisee-scorecard-v2__catering-sales-track-fill"
                              style={{ width: `${cateringSalesWidth}%` }}
                            ></span>
                          </div>
                        </div>

                        <div className="franchisee-scorecard-v2__catering-mix-block">
                          <div className="franchisee-scorecard-v2__catering-mix-rows">
                            <div className="franchisee-scorecard-v2__catering-mix-row">
                              <div className="franchisee-scorecard-v2__catering-mix-label-group">
                                <span className="franchisee-scorecard-v2__catering-dot franchisee-scorecard-v2__catering-dot--online"></span>
                                <span className="franchisee-scorecard-v2__catering-mix-label">
                                  Online Orders
                                </span>
                              </div>
                              <span className="franchisee-scorecard-v2__catering-mix-value franchisee-scorecard-v2__catering-mix-value--online">
                                {formatPctUnsigned(onlineOrdersPct)}
                              </span>
                            </div>

                            <div className="franchisee-scorecard-v2__catering-mix-row">
                              <div className="franchisee-scorecard-v2__catering-mix-label-group">
                                <span className="franchisee-scorecard-v2__catering-dot franchisee-scorecard-v2__catering-dot--instore"></span>
                                <span className="franchisee-scorecard-v2__catering-mix-label">
                                  In-Store Orders
                                </span>
                              </div>
                              <span className="franchisee-scorecard-v2__catering-mix-value franchisee-scorecard-v2__catering-mix-value--instore">
                                {formatPctUnsigned(inStoreOrdersPct)}
                              </span>
                            </div>
                          </div>

                          <div className="franchisee-scorecard-v2__catering-mix-track">
                            <span
                              className="franchisee-scorecard-v2__catering-mix-track-fill franchisee-scorecard-v2__catering-mix-track-fill--online"
                              style={{ width: `${onlineOrdersWidth}%` }}
                            ></span>
                            <span
                              className="franchisee-scorecard-v2__catering-mix-track-fill franchisee-scorecard-v2__catering-mix-track-fill--instore"
                              style={{ width: `${inStoreOrdersWidth}%` }}
                            ></span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>

                  <section className="franchisee-scorecard-v2__feature-card franchisee-scorecard-v2__feature-card--guest">
                    <div className="franchisee-scorecard-v2__guest-shell">
                      <div className="franchisee-scorecard-v2__guest-header">
                        <span
                          className="franchisee-scorecard-v2__guest-header-star"
                          aria-hidden="true"
                        >
                          ★
                        </span>
                        <span className="franchisee-scorecard-v2__guest-header-title">
                          Guest Satisfaction
                        </span>
                      </div>

                      <div className="franchisee-scorecard-v2__guest-layout">
                        <div className="franchisee-scorecard-v2__guest-block">
                          <div className="franchisee-scorecard-v2__guest-metric-label">
                            <span aria-hidden="true">↗</span>
                            Momos Score
                          </div>
                          <div className="franchisee-scorecard-v2__guest-metric-value franchisee-scorecard-v2__guest-metric-value--green">
                            {formatNumber(momosScore, 1)}
                          </div>
                          <div className="franchisee-scorecard-v2__guest-progress">
                            <span
                              style={{
                                width: `${scoreRangePct(
                                  momosScore,
                                  momosScoreMin,
                                  momosScoreMax,
                                )}%`,
                              }}
                            ></span>
                          </div>
                        </div>

                        <div className="franchisee-scorecard-v2__guest-block">
                          <div className="franchisee-scorecard-v2__guest-metric-label">
                            <span aria-hidden="true">☆</span>
                            Google Reviews
                          </div>
                          <div className="franchisee-scorecard-v2__guest-metric-inline">
                            <span className="franchisee-scorecard-v2__guest-metric-value franchisee-scorecard-v2__guest-metric-value--gold">
                              {formatNumber(googleReviewsAvg, 1)}
                            </span>
                            <span className="franchisee-scorecard-v2__guest-stars">
                              {starsFromRating(googleReviewsAvg)}
                            </span>
                          </div>
                        </div>

                        <div className="franchisee-scorecard-v2__guest-block">
                          <div className="franchisee-scorecard-v2__guest-metric-label">
                            <span aria-hidden="true">⚟</span>
                            Negative Mentions
                          </div>
                          <div className="franchisee-scorecard-v2__guest-metric-value franchisee-scorecard-v2__guest-metric-value--red">
                            {negativeMentions.toLocaleString()}
                          </div>
                          <div className="franchisee-scorecard-v2__guest-subtext">
                            Last 30 days
                          </div>
                        </div>

                        <div className="franchisee-scorecard-v2__guest-block">
                          <div className="franchisee-scorecard-v2__guest-metric-label">
                            <span aria-hidden="true">◻</span>
                            Survey Responses
                          </div>
                          <div className="franchisee-scorecard-v2__guest-metric-value franchisee-scorecard-v2__guest-metric-value--cyan">
                            {surveyResponses.toLocaleString()}
                          </div>
                          <div className="franchisee-scorecard-v2__guest-subtext">
                            Last 30 days
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>
                </div>
              </Fragment>
            ) : (
              <Fragment>
                <div className="franchisee-scorecard-v2__kpi-grid">
                  {Array.from({ length: 4 }).map((_, index) => (
                    <article
                      className="franchisee-scorecard-v2__kpi-card franchisee-scorecard-v2__card-skeleton"
                      key={`kpi-skeleton-${index}`}
                    >
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--sm" />
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--lg" />
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--md" />
                    </article>
                  ))}
                </div>

                <div className="franchisee-scorecard-v2__feature-grid">
                  {Array.from({ length: 2 }).map((_, index) => (
                    <section
                      className="franchisee-scorecard-v2__feature-card franchisee-scorecard-v2__card-skeleton"
                      key={`feature-skeleton-${index}`}
                    >
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--sm" />
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--md" />
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--md" />
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--bar" />
                    </section>
                  ))}
                </div>
              </Fragment>
            )}

            <section className="franchisee-scorecard-v2__benchmark">
              <div className="franchisee-scorecard-v2__benchmark-title">
                Cohort Benchmark
              </div>
              <div className="franchisee-scorecard-v2__cohort-tabs">
                <Button
                  variant="light"
                  className={`franchisee-scorecard-v2__cohort-btn ${selectedPeerType === "system_avg" ? "is-active" : ""}`}
                  onClick={() => {
                    setSelectedPeerType("system_avg");
                  }}
                >
                  System Avg
                </Button>
                {cohortButtons.map((cohortButton) => {
                  const isActive = selectedPeerType === cohortButton.value;
                  const isLaborCohort =
                    cohortButton.value === "labor_hours_quartile";
                  const isPurchasesCohort =
                    cohortButton.value === "cogs_quartile" ||
                    cohortButton.value === "invoice_quartile";
                  const unavailable =
                    (isLaborCohort &&
                      (overview?.laborReliability?.benchmarkEligible ===
                        false ||
                        overview?.laborPeerBenchmarkAvailable === false)) ||
                    (isPurchasesCohort &&
                      (overview?.invoicePurchasesReliability
                        ?.benchmarkEligible === false ||
                        overview?.invoicePurchasesPeerBenchmarkAvailable ===
                          false));
                  return (
                    <Button
                      key={cohortButton.value}
                      variant="light"
                      className={`franchisee-scorecard-v2__cohort-btn ${isActive ? "is-active" : ""}`}
                      disabled={unavailable}
                      title={
                        unavailable
                          ? "This store does not have complete, benchmark-eligible data for this cohort."
                          : undefined
                      }
                      onClick={() => {
                        setSelectedPeerType(cohortButton.value);
                      }}
                    >
                      {cohortButton.label}
                    </Button>
                  );
                })}
              </div>

              {overview !== null && !showBenchmarkLoading ? (
                <div className="franchisee-scorecard-v2__benchmark-list">
                  {benchmarkRows.map((benchmarkRow) => {
                    const scale = benchmarkScale(
                      benchmarkRow.storeValue,
                      benchmarkRow.medianValue,
                      benchmarkRow.rangeMin,
                      benchmarkRow.rangeMax,
                    );
                    const labelsOverlap =
                      Math.abs(scale.storeOffsetPct - scale.medianOffsetPct) <
                      12;
                    const footClassName =
                      `franchisee-scorecard-v2__benchmark-foot ${
                        labelsOverlap
                          ? "franchisee-scorecard-v2__benchmark-foot--stacked"
                          : ""
                      }`.trim();
                    return (
                      <article
                        className="franchisee-scorecard-v2__benchmark-row"
                        key={benchmarkRow.id}
                      >
                        <div className="franchisee-scorecard-v2__benchmark-row-head">
                          <div className="franchisee-scorecard-v2__benchmark-row-label">
                            {benchmarkRow.label.toUpperCase()}
                          </div>
                          <div className="franchisee-scorecard-v2__benchmark-row-range">
                            Min: {benchmarkRow.formatValue(scale.min)} · Max:{" "}
                            {benchmarkRow.formatValue(scale.max)}
                          </div>
                        </div>
                        <div
                          className={`franchisee-scorecard-v2__benchmark-track franchisee-scorecard-v2__benchmark-track--${benchmarkRow.gradientDirection}`}
                        >
                          <span className="franchisee-scorecard-v2__benchmark-track-fill"></span>
                          <span className="franchisee-scorecard-v2__benchmark-midline"></span>
                          <span
                            className="franchisee-scorecard-v2__benchmark-median-cap franchisee-scorecard-v2__benchmark-median-cap--top"
                            style={{ left: `${scale.medianOffsetPct}%` }}
                          ></span>
                          <span
                            className="franchisee-scorecard-v2__benchmark-median-cap franchisee-scorecard-v2__benchmark-median-cap--bottom"
                            style={{ left: `${scale.medianOffsetPct}%` }}
                          ></span>
                          <span
                            className="franchisee-scorecard-v2__benchmark-median"
                            style={{ left: `${scale.medianOffsetPct}%` }}
                          ></span>
                          <span
                            className={`franchisee-scorecard-v2__benchmark-marker franchisee-scorecard-v2__benchmark-marker--${benchmarkRow.storeTone}`}
                            style={{ left: `${scale.storeOffsetPct}%` }}
                          ></span>
                        </div>
                        <div className={footClassName}>
                          <span className="franchisee-scorecard-v2__benchmark-scale-min">
                            {benchmarkRow.formatValue(scale.min)}
                          </span>
                          <span
                            className={`franchisee-scorecard-v2__benchmark-median-label ${
                              labelsOverlap
                                ? "franchisee-scorecard-v2__benchmark-label--stack-bottom"
                                : ""
                            }`}
                            style={{ left: `${scale.medianOffsetPct}%` }}
                          >
                            Median:{" "}
                            {benchmarkRow.formatValue(benchmarkRow.medianValue)}
                          </span>
                          <span
                            className={`franchisee-scorecard-v2__benchmark-store-label ${
                              labelsOverlap
                                ? "franchisee-scorecard-v2__benchmark-label--stack-top"
                                : ""
                            } ${toneClass(benchmarkRow.storeTone)}`}
                            style={{ left: `${scale.storeOffsetPct}%` }}
                          >
                            Store:{" "}
                            {benchmarkRow.formatValue(benchmarkRow.storeValue)}
                          </span>
                          <span className="franchisee-scorecard-v2__benchmark-scale-max">
                            {benchmarkRow.formatValue(scale.max)}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="franchisee-scorecard-v2__benchmark-list">
                  {Array.from({ length: 4 }).map((_, index) => (
                    <article
                      className="franchisee-scorecard-v2__benchmark-row franchisee-scorecard-v2__card-skeleton"
                      key={`benchmark-skeleton-${index}`}
                    >
                      <div className="franchisee-scorecard-v2__benchmark-row-head">
                        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--sm" />
                        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--md" />
                      </div>
                      <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--track" />
                      <div className="franchisee-scorecard-v2__benchmark-foot">
                        <div className="franchisee-scorecard-v2__skeleton-el franchisee-scorecard-v2__inline-skeleton franchisee-scorecard-v2__inline-skeleton--foot" />
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </Fragment>
        ) : null}
      </div>
    </Fragment>
  );
}
