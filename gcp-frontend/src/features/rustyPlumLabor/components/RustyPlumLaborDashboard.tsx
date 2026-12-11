import dynamic from "next/dynamic";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Button,
  ButtonGroup,
  Card,
  Col,
  Form,
  OverlayTrigger,
  Placeholder,
  Row,
  Table,
  Tooltip,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import {
  analyticsBrandLabel,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { fetchStores, type Store } from "@/src/lib/api/stores";

import type {
  MetricReliability,
  MetricReliabilityStatus,
} from "../../dataQuality/types";

import {
  getPlumLaborTrends,
  runPlumDailyLaborReport,
} from "../api/rustyPlumLaborApi";
import type {
  PlumDailyLaborStoreRow,
  PlumDailyLaborReportResponse,
  PlumLaborTrendResponse,
} from "../api/types";
import styles from "./RustyPlumLaborDashboard.module.css";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

const DOW_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON_SUN_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TREND_COLORS = [
  "#2563eb",
  "#ef4444",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#f97316",
  "#0ea5e9",
];

type LaborStoreOption = {
  idNum: number;
  storeKey: string;
  displayName: string;
};

type TrendTarget = {
  storeIdNum: number;
  storeKey: string;
  storeName: string;
};

type TrendView = "weekly" | "dow";
type TrendMetric = "labor_pct_net_sales" | "orders_per_labor_hour";

type TrendSeries = {
  name: string;
  data: Array<number | null>;
};

type ExcludedStoreDetail = {
  storeKey: string;
  storeName: string;
  excludedPoints: number;
  reason: string;
};

function formatLocalYmd(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function defaultBusiDate() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return formatLocalYmd(d);
}

function normalizeStoreKey(raw: string | number | null | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const digits = text.replace(/\D/g, "");
  if (!digits) return text;
  const normalized = digits.replace(/^0+/, "");
  return normalized || "0";
}

function parseNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  const parsed = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function formatNum(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatPercent(value: number | null): string {
  return value === null || !Number.isFinite(value)
    ? "-"
    : `${value.toFixed(2)}%`;
}

function formatCurrency(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function formatShortDate(ymd: string): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  if (!year || !month || !day) return ymd;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

function formatMetricValue(
  value: number | null | undefined,
  opts: { asPercent: boolean },
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "-";
  }
  return opts.asPercent ? `${value.toFixed(2)}%` : value.toFixed(2);
}

function getUtcDayIndex(ymd: string): number {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  if (!year || !month || !day) return 0;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCDay();
}

function getRollingWeekDatesEndingAt(asOf: string): string[] {
  const [year, month, day] = asOf.split("-").map((v) => Number.parseInt(v, 10));
  if (!year || !month || !day) return [];

  const out: string[] = [];
  const end = new Date(Date.UTC(year, month - 1, day));
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

type LaborDisplayRow = {
  storeKey: string;
  storeName: string;
  noData: boolean;
  displayEligible: boolean;
  status: MetricReliabilityStatus;
  reason: string;
  source: string | null;
  freshThroughDate: string | null;
  reliability: MetricReliability | null;
  laborHours: number | null;
  laborCost: number | null;
  laborPctNetSales: number | null;
  salesPerLaborHour: number | null;
  ordersPerLaborHour: number | null;
};

type LaborSortKey =
  | "store"
  | "quality"
  | "laborHours"
  | "laborCost"
  | "laborPctNetSales"
  | "salesPerLaborHour"
  | "ordersPerLaborHour";

type LaborSortState = {
  key: LaborSortKey;
  direction: "asc" | "desc";
};

function laborStatusLabel(status: MetricReliabilityStatus): string {
  switch (status) {
    case "complete":
      return "Valid";
    case "partial":
      return "Partial";
    case "insufficient":
      return "Insufficient";
    case "missing":
      return "Missing";
    case "stale":
      return "Stale";
    case "suspect_zero":
      return "Zero needs review";
    case "not_connected":
      return "Not connected";
    case "not_supported":
      return "Not supported";
    case "not_applicable":
      return "Not applicable";
    case "unverified":
      return "Unverified";
    default:
      return status;
  }
}

function laborStatusVariant(
  status: MetricReliabilityStatus,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "complete") return "success";
  if (status === "partial" || status === "stale") return "warning";
  if (
    status === "missing" ||
    status === "insufficient" ||
    status === "suspect_zero"
  ) {
    return "danger";
  }
  return "secondary";
}

function sourceLabel(source: string | null): string {
  if (!source) return "-";
  if (source === "plum_pos") return "Plum";
  if (source === "toast_pos") return "Toast";
  if (source === "altametrics") return "Altametrics";
  return source;
}

const LABOR_STATUS_SORT_RANK: Record<MetricReliabilityStatus, number> = {
  complete: 0,
  partial: 1,
  stale: 2,
  insufficient: 3,
  suspect_zero: 4,
  missing: 5,
  unverified: 6,
  not_connected: 7,
  not_supported: 8,
  not_applicable: 9,
};

function laborRowSortRank(row: LaborDisplayRow): number {
  if (row.status === "complete" && (!row.displayEligible || row.noData)) {
    return LABOR_STATUS_SORT_RANK.missing;
  }
  return LABOR_STATUS_SORT_RANK[row.status];
}

function compareStoreKeys(left: LaborDisplayRow, right: LaborDisplayRow) {
  const leftStoreNumber = Number(left.storeKey);
  const rightStoreNumber = Number(right.storeKey);
  if (Number.isFinite(leftStoreNumber) && Number.isFinite(rightStoreNumber)) {
    const storeNumberDifference = leftStoreNumber - rightStoreNumber;
    if (storeNumberDifference !== 0) return storeNumberDifference;
  }
  return (
    left.storeKey.localeCompare(right.storeKey) ||
    left.storeName.localeCompare(right.storeName)
  );
}

function compareLaborRows(left: LaborDisplayRow, right: LaborDisplayRow) {
  return (
    laborRowSortRank(left) - laborRowSortRank(right) ||
    compareStoreKeys(left, right)
  );
}

function compareStoreNames(left: LaborDisplayRow, right: LaborDisplayRow) {
  return (
    left.storeName.localeCompare(right.storeName, "en", {
      numeric: true,
      sensitivity: "base",
    }) || left.storeKey.localeCompare(right.storeKey, "en", { numeric: true })
  );
}

function metricForSort(row: LaborDisplayRow, key: LaborSortKey): number | null {
  switch (key) {
    case "laborHours":
      return row.laborHours;
    case "laborCost":
      return row.laborCost;
    case "laborPctNetSales":
      return row.laborPctNetSales;
    case "salesPerLaborHour":
      return row.salesPerLaborHour;
    case "ordersPerLaborHour":
      return row.ordersPerLaborHour;
    default:
      return null;
  }
}

function compareNullableMetrics(
  left: number | null,
  right: number | null,
  direction: LaborSortState["direction"],
) {
  const leftMissing = left === null || !Number.isFinite(left);
  const rightMissing = right === null || !Number.isFinite(right);
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;
  const difference = (left as number) - (right as number);
  return direction === "asc" ? difference : -difference;
}

function compareLaborRowsForSort(
  left: LaborDisplayRow,
  right: LaborDisplayRow,
  sort: LaborSortState,
) {
  const rankDifference = laborRowSortRank(left) - laborRowSortRank(right);

  if (sort.key === "quality") {
    const directedRank =
      sort.direction === "asc" ? rankDifference : -rankDifference;
    return directedRank || compareStoreKeys(left, right);
  }

  // Keep trustworthy rows above limited/unavailable rows for every metric
  // sort. The selected column controls the order within each quality group.
  if (rankDifference !== 0) return rankDifference;

  if (sort.key === "store") {
    const storeDifference = compareStoreNames(left, right);
    return sort.direction === "asc" ? storeDifference : -storeDifference;
  }

  return (
    compareNullableMetrics(
      metricForSort(left, sort.key),
      metricForSort(right, sort.key),
      sort.direction,
    ) || compareStoreKeys(left, right)
  );
}

function LaborSortHeader({
  label,
  sortKey,
  sort,
  onSort,
  align = "start",
}: {
  label: string;
  sortKey: LaborSortKey;
  sort: LaborSortState;
  onSort: (key: LaborSortKey) => void;
  align?: "start" | "end";
}) {
  const active = sort.key === sortKey;
  const ariaSort = active
    ? sort.direction === "asc"
      ? "ascending"
      : "descending"
    : "none";
  const icon = active
    ? sort.direction === "asc"
      ? "ri-arrow-up-s-line"
      : "ri-arrow-down-s-line"
    : "ri-expand-up-down-line";
  const nextDirection = active
    ? sort.direction === "asc"
      ? "descending"
      : "ascending"
    : sortKey === "store"
      ? "ascending"
      : "descending";

  return (
    <th scope="col" aria-sort={ariaSort}>
      <button
        type="button"
        className={`${styles.sortButton} ${
          align === "end" ? styles.sortButtonEnd : ""
        }`}
        onClick={() => onSort(sortKey)}
        aria-label={`Sort ${label} ${nextDirection}`}
      >
        <span>{label}</span>
        <i
          className={`${icon} ${active ? styles.sortIconActive : ""}`}
          aria-hidden="true"
        />
      </button>
    </th>
  );
}

function LaborSummaryCard({
  icon,
  label,
  value,
  meta,
  loading,
  info,
}: {
  icon: string;
  label: string;
  value: React.ReactNode;
  meta?: React.ReactNode;
  loading: boolean;
  info?: React.ReactNode;
}) {
  return (
    <Card className={`custom-card h-100 ${styles.summaryCard}`}>
      <Card.Body className={styles.summaryCardBody} aria-busy={loading}>
        {loading ? (
          <Placeholder animation="glow" as="div" aria-hidden="true">
            <Placeholder xs={4} className="mb-3" />
            <Placeholder xs={7} size="lg" className="mb-2" />
            <Placeholder xs={5} />
          </Placeholder>
        ) : (
          <>
            <span className={styles.summaryIcon} aria-hidden="true">
              <i className={icon} />
            </span>
            <div className={styles.summaryContent}>
              <div className={styles.summaryLabelRow}>
                <span className={styles.summaryLabel}>{label}</span>
                {info}
              </div>
              <strong className={styles.summaryValue}>{value}</strong>
              {meta ? <span className={styles.summaryMeta}>{meta}</span> : null}
            </div>
          </>
        )}
      </Card.Body>
    </Card>
  );
}

function CoverageSummaryInfo({
  expectedCount,
  validCount,
  missingCount,
  suspectCount,
  unsupportedCount,
}: {
  expectedCount: number;
  validCount: number;
  missingCount: number;
  suspectCount: number;
  unsupportedCount: number;
}) {
  const detail = `${validCount} of ${expectedCount} expected stores are valid. ${missingCount} ${missingCount === 1 ? "is" : "are"} missing or incomplete, ${suspectCount} ${suspectCount === 1 ? "has" : "have"} zero labor needing review, and ${unsupportedCount} ${unsupportedCount === 1 ? "is" : "are"} unavailable or unsupported.`;
  return (
    <OverlayTrigger
      placement="top"
      trigger={["hover", "focus"]}
      overlay={
        <Tooltip id="labor-coverage-summary-tooltip" className={styles.tooltip}>
          {detail}
        </Tooltip>
      }
    >
      <button
        type="button"
        className={styles.infoButton}
        aria-label={`Coverage details. ${detail}`}
      >
        <i className="ri-information-line" aria-hidden="true" />
      </button>
    </OverlayTrigger>
  );
}

function LaborQualityIndicator({ row }: { row: LaborDisplayRow }) {
  const label = laborStatusLabel(row.status);
  const reason =
    row.status === "suspect_zero"
      ? "Plum returned 0 labor hours and $0 labor cost for a day the store appears to have operated. This is unverified, not confirmed zero labor, so the store is excluded from totals and trends until the zero is confirmed."
      : row.reason;
  const reliability = row.reliability;
  const coverage =
    reliability && reliability.expectedUnits > 0
      ? `${reliability.validUnits}/${reliability.expectedUnits} valid days${
          reliability.coveragePct === null
            ? ""
            : ` (${reliability.coveragePct.toFixed(1)}%)`
        }`
      : "No expected operating days";
  const finality = reliability
    ? reliability.finalityStatus === "final"
      ? "Final"
      : "Provisional"
    : "-";
  const officialUse = reliability?.officialEligible ? "Eligible" : "Withheld";
  const ariaDetail = `${label}. ${reason} Expected source ${sourceLabel(
    row.source,
  )}. Fresh through ${row.freshThroughDate ?? "unavailable"}. ${coverage}. ${
    finality
  }. Official use ${officialUse}.`;

  return (
    <OverlayTrigger
      placement="top"
      trigger={["hover", "focus"]}
      overlay={
        <Tooltip
          id={`labor-quality-${row.storeKey}`}
          className={styles.tooltip}
        >
          <div className={styles.tooltipBody}>
            <strong>{label}</strong>
            <span>{reason}</span>
            <dl>
              <div>
                <dt>Expected source</dt>
                <dd>{sourceLabel(row.source)}</dd>
              </div>
              <div>
                <dt>Fresh through</dt>
                <dd>{row.freshThroughDate ?? "-"}</dd>
              </div>
              <div>
                <dt>Coverage</dt>
                <dd>{coverage}</dd>
              </div>
              <div>
                <dt>Use</dt>
                <dd>
                  {finality} · {officialUse}
                </dd>
              </div>
            </dl>
          </div>
        </Tooltip>
      }
    >
      <button
        type="button"
        className={styles.qualityTrigger}
        aria-label={ariaDetail}
      >
        <span
          className={`${styles.statusDot} bg-${laborStatusVariant(row.status)}`}
          aria-hidden="true"
        />
        <span>{label}</span>
        <i className="ri-information-line" aria-hidden="true" />
      </button>
    </OverlayTrigger>
  );
}

function LaborTableSkeleton() {
  return (
    <>
      {Array.from({ length: 6 }, (_, rowIndex) => (
        <tr key={`labor-row-skeleton-${rowIndex}`} aria-hidden="true">
          {[8, 6, 5, 5, 5, 5, 5].map((width, cellIndex) => (
            <td key={`labor-cell-skeleton-${rowIndex}-${cellIndex}`}>
              <Placeholder animation="glow" as="span" className="d-block">
                <Placeholder xs={width} />
              </Placeholder>
              {cellIndex === 0 ? (
                <Placeholder animation="glow" as="span" className="d-block">
                  <Placeholder xs={4} size="sm" />
                </Placeholder>
              ) : null}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

function LaborChartSkeleton() {
  return (
    <div className={styles.chartSkeleton} aria-hidden="true">
      <div className={styles.chartSkeletonLegend}>
        <span />
        <span />
      </div>
      <div className={styles.chartSkeletonPlot}>
        {Array.from({ length: 5 }, (_, index) => (
          <span key={`labor-chart-grid-${index}`} />
        ))}
      </div>
    </div>
  );
}

export type PlumLaborDashboardProps = {
  brandKey: AnalyticsBrand;
};

export function PlumLaborDashboard({ brandKey }: PlumLaborDashboardProps) {
  const brandLabel = analyticsBrandLabel(brandKey);
  const [busiDate, setBusiDate] = useState(defaultBusiDate());
  const [stores, setStores] = useState<LaborStoreOption[]>([]);
  const [rowsByStoreKey, setRowsByStoreKey] = useState<
    Record<string, PlumDailyLaborStoreRow>
  >({});
  const [serverQualitySummary, setServerQualitySummary] =
    useState<PlumDailyLaborReportResponse["qualitySummary"]>();
  const [storeFilterKey, setStoreFilterKey] = useState("all");
  const [storeSearch, setStoreSearch] = useState("");
  const [laborSort, setLaborSort] = useState<LaborSortState>({
    key: "quality",
    direction: "asc",
  });
  const [loadingStores, setLoadingStores] = useState(true);
  const [loadingLabor, setLoadingLabor] = useState(true);
  const [loadedLaborDate, setLoadedLaborDate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const laborRequestId = useRef(0);

  const [trendView, setTrendView] = useState<TrendView>("weekly");
  const [trendMetric, setTrendMetric] = useState<TrendMetric>(
    "labor_pct_net_sales",
  );
  const [trendDataByStoreKey, setTrendDataByStoreKey] = useState<
    Record<string, PlumLaborTrendResponse>
  >({});
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);

  const loadStores = useCallback(async () => {
    setLoadingStores(true);
    try {
      const list = await fetchStores(brandKey, {
        accessModule: "rusty-plum-labor-report",
      });
      const parsed = list
        .map((s: Store) => {
          const idNum = Number.parseInt(String(s.store_key), 10);
          if (!Number.isFinite(idNum) || idNum <= 0) return null;
          return {
            idNum,
            storeKey: String(s.store_key),
            displayName: String(s.display_name),
          };
        })
        .filter((x): x is LaborStoreOption => x !== null)
        .sort((a, b) => a.idNum - b.idNum);
      setStores(parsed);
      if (parsed.length === 0) setLoadingLabor(false);
    } catch (loadError) {
      setStores([]);
      setLoadingLabor(false);
      setError(
        loadError instanceof Error
          ? loadError.message
          : `Failed to load ${brandLabel} stores.`,
      );
    } finally {
      setLoadingStores(false);
    }
  }, [brandKey, brandLabel]);

  const loadLabor = useCallback(
    async (targetDate: string, targetStores: LaborStoreOption[]) => {
      if (!targetDate) return;
      const requestId = laborRequestId.current + 1;
      laborRequestId.current = requestId;
      setLoadingLabor(true);
      setLoadedLaborDate(null);
      setServerQualitySummary(undefined);
      setError(null);
      try {
        const resp = await runPlumDailyLaborReport(
          brandKey,
          targetDate,
          targetStores.map((s) => s.idNum),
        );
        if (requestId !== laborRequestId.current) return;
        const nextMap: Record<string, PlumDailyLaborStoreRow> = {};
        for (const row of resp.stores ?? []) {
          const key = normalizeStoreKey(row.store_id);
          if (!key) continue;
          nextMap[key] = row;
        }
        setRowsByStoreKey(nextMap);
        setServerQualitySummary(resp.qualitySummary);
        setLoadedLaborDate(targetDate);
      } catch (err) {
        if (requestId !== laborRequestId.current) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(detail);
      } finally {
        if (requestId === laborRequestId.current) setLoadingLabor(false);
      }
    },
    [brandKey],
  );

  useEffect(() => {
    void loadStores();
  }, [loadStores]);

  useEffect(() => {
    if (stores.length === 0) return;
    void loadLabor(busiDate, stores);
  }, [busiDate, loadLabor, stores]);

  const reportReady = loadedLaborDate === busiDate;
  const reportLoading = loadingStores || loadingLabor;

  const displayRows = useMemo<LaborDisplayRow[]>(() => {
    return stores
      .map((store) => {
        const storeKey = normalizeStoreKey(store.storeKey);
        const row = rowsByStoreKey[storeKey];
        const rawStatus = String(row?.status_code ?? "");
        const noData = row?.no_data === true || rawStatus === "no_data";
        const reliability = row?.laborReliability ?? row?.reliability ?? null;
        const laborHours = parseNum(row?.labor_hours);
        const laborCost = parseNum(row?.labor_cost);
        const reportedStatus =
          reliability?.qualityStatus ?? reliability?.status ?? null;
        const inferredStatus: MetricReliabilityStatus = !row
          ? "missing"
          : noData
            ? "missing"
            : laborHours === null || laborCost === null
              ? "insufficient"
              : laborHours <= 0 || laborCost <= 0
                ? "suspect_zero"
                : "complete";
        const status = reportedStatus ?? inferredStatus;
        const reason =
          reliability?.reason ??
          (!row
            ? "No labor row was returned for this expected store and date."
            : noData
              ? "The source returned a no-data placeholder; this is not zero labor."
              : reliability?.valueState === "verified_zero"
                ? "Zero labor is covered by an active verified-zero attestation."
                : status === "suspect_zero"
                  ? "Zero hours and cost require verification before use."
                  : status === "insufficient"
                    ? "The labor row is missing hours or cost."
                    : "Labor row is available for this date.");
        const allowValues =
          reliability?.displayEligible ?? status === "complete";

        return {
          storeKey,
          storeName: row?.store_name || store.displayName,
          noData,
          displayEligible: allowValues,
          status,
          reason,
          source:
            reliability?.expectedSource ??
            row?.expected_source ??
            row?.source ??
            null,
          freshThroughDate:
            reliability?.freshThroughDate ?? row?.busiDate ?? null,
          reliability,
          laborHours: allowValues ? laborHours : null,
          laborCost: allowValues ? laborCost : null,
          laborPctNetSales: allowValues
            ? parseNum(row?.labor_pct_net_sales)
            : null,
          salesPerLaborHour: allowValues
            ? parseNum(row?.sales_per_labor_hour)
            : null,
          ordersPerLaborHour: allowValues
            ? parseNum(row?.orders_per_labor_hour)
            : null,
        };
      })
      .sort((a, b) => Number(a.storeKey) - Number(b.storeKey));
  }, [rowsByStoreKey, stores]);

  const filteredRows = useMemo(() => {
    if (!reportReady) return [];
    const selectedRows =
      storeFilterKey === "all"
        ? displayRows
        : displayRows.filter((row) => row.storeKey === storeFilterKey);
    return [...selectedRows].sort(compareLaborRows);
  }, [displayRows, reportReady, storeFilterKey]);

  const tableRows = useMemo(() => {
    const query = storeSearch.trim().toLocaleLowerCase();
    const queryDigits = query.replace(/\D/g, "").replace(/^0+/, "");
    const searchedRows = query
      ? filteredRows.filter((row) => {
          const searchableText =
            `${row.storeName} ${row.storeKey} #${row.storeKey} store ${row.storeKey} store #${row.storeKey}`.toLocaleLowerCase();
          return (
            searchableText.includes(query) ||
            (Boolean(queryDigits) && row.storeKey.includes(queryDigits))
          );
        })
      : filteredRows;

    return [...searchedRows].sort((left, right) =>
      compareLaborRowsForSort(left, right, laborSort),
    );
  }, [filteredRows, laborSort, storeSearch]);

  const handleLaborSort = useCallback((key: LaborSortKey) => {
    setLaborSort((current) => {
      if (current.key === key) {
        return {
          key,
          direction: current.direction === "asc" ? "desc" : "asc",
        };
      }
      return {
        key,
        direction: key === "quality" || key === "store" ? "asc" : "desc",
      };
    });
  }, []);

  useEffect(() => {
    if (storeFilterKey === "all") return;
    if (!displayRows.some((row) => row.storeKey === storeFilterKey)) {
      setStoreFilterKey("all");
    }
  }, [displayRows, storeFilterKey]);

  const summary = useMemo(() => {
    const withData = filteredRows.filter(
      (row) => row.status === "complete" && row.displayEligible && !row.noData,
    );
    const usingFleetSummary =
      storeFilterKey === "all" ? serverQualitySummary : undefined;
    const totalHours = withData.reduce(
      (sum, r) => sum + (r.laborHours ?? 0),
      0,
    );
    const totalCost = withData.reduce((sum, r) => sum + (r.laborCost ?? 0), 0);
    const pctRows = withData
      .map((r) => r.laborPctNetSales)
      .filter((v): v is number => v !== null);
    const avgPct =
      pctRows.length > 0
        ? pctRows.reduce((sum, v) => sum + v, 0) / pctRows.length
        : null;

    return {
      expectedCount:
        usingFleetSummary?.expectedStores ??
        filteredRows.filter(
          (row) =>
            row.status !== "not_supported" &&
            row.status !== "not_connected" &&
            row.status !== "not_applicable" &&
            row.status !== "unverified",
        ).length,
      validCount: usingFleetSummary?.validStores ?? withData.length,
      missingCount:
        usingFleetSummary?.missingStores ??
        filteredRows.filter(
          (row) =>
            row.status === "missing" ||
            row.status === "partial" ||
            row.status === "insufficient" ||
            row.status === "stale",
        ).length,
      suspectCount:
        usingFleetSummary?.suspectZeroStores ??
        filteredRows.filter((row) => row.status === "suspect_zero").length,
      unsupportedCount:
        usingFleetSummary?.unsupportedStores ??
        filteredRows.filter(
          (row) =>
            row.status === "not_supported" ||
            row.status === "not_connected" ||
            row.status === "not_applicable",
        ).length,
      totalHours,
      totalCost,
      avgPct:
        storeFilterKey === "all" &&
        serverQualitySummary?.weightedLaborPctNetSales !== undefined
          ? serverQualitySummary.weightedLaborPctNetSales
          : avgPct,
      avgLabel:
        storeFilterKey === "all" &&
        serverQualitySummary?.weightedLaborPctNetSales !== undefined
          ? "Weighted Labor %"
          : "Avg Valid Store Labor %",
    };
  }, [filteredRows, serverQualitySummary, storeFilterKey]);

  const trendTargets = useMemo<TrendTarget[]>(() => {
    const sourceStores =
      storeFilterKey === "all"
        ? stores
        : stores.filter(
            (store) => normalizeStoreKey(store.storeKey) === storeFilterKey,
          );

    return sourceStores.map((store) => ({
      storeIdNum: store.idNum,
      storeKey: normalizeStoreKey(store.storeKey),
      storeName: store.displayName,
    }));
  }, [storeFilterKey, stores]);

  const shouldAverageSeries = useMemo(
    () => storeFilterKey === "all" && trendTargets.length > 5,
    [storeFilterKey, trendTargets.length],
  );

  useEffect(() => {
    if (!busiDate || trendTargets.length === 0) {
      setTrendDataByStoreKey({});
      setTrendError(null);
      setTrendLoading(false);
      return;
    }

    let cancelled = false;

    const loadTrend = async () => {
      setTrendLoading(true);
      setTrendError(null);
      try {
        const response = await getPlumLaborTrends(
          brandKey,
          trendTargets.map((target) => target.storeIdNum),
          busiDate,
          180,
        );
        if (cancelled) return;

        const nextByStoreKey: Record<string, PlumLaborTrendResponse> = {};
        for (const trend of response.stores ?? []) {
          const storeKey = normalizeStoreKey(trend.storeKey ?? trend.storeId);
          if (storeKey) nextByStoreKey[storeKey] = trend;
        }
        setTrendDataByStoreKey(nextByStoreKey);
        setTrendError(null);
      } catch (loadError) {
        if (cancelled) return;
        setTrendDataByStoreKey({});
        const detail =
          loadError instanceof Error ? loadError.message : "unknown error";
        setTrendError(
          `Could not load labor trends for this store selection. ${detail}`,
        );
      } finally {
        if (!cancelled) setTrendLoading(false);
      }
    };

    void loadTrend();

    return () => {
      cancelled = true;
    };
  }, [brandKey, busiDate, trendTargets]);

  const trendMeta = useMemo(() => {
    if (trendMetric === "labor_pct_net_sales") {
      return {
        label: "Labor Cost / Net Sales",
        yAxisTitle: "Labor Cost / Net Sales (%)",
        formatter: (value: number | null | undefined) =>
          formatMetricValue(value, { asPercent: true }),
      };
    }
    return {
      label: "Orders / Labor Hr",
      yAxisTitle: "Orders / Labor Hr",
      formatter: (value: number | null | undefined) =>
        formatMetricValue(value, { asPercent: false }),
    };
  }, [trendMetric]);

  const trendPrepared = useMemo(() => {
    const targetsWithData = trendTargets.filter(
      (target) => trendDataByStoreKey[target.storeKey] !== undefined,
    );

    if (targetsWithData.length === 0) {
      return {
        categories: [] as string[],
        series: [] as TrendSeries[],
        pointCount: 0,
        rangeStart: null as string | null,
        rangeEnd: null as string | null,
        excludedZeroCount: 0,
        excludedStores: [] as ExcludedStoreDetail[],
        weeklyDayLabels: [] as string[],
        contributorCounts: [] as number[],
        expectedContributors: trendTargets.length,
      };
    }

    if (trendView === "weekly") {
      const weekDates = getRollingWeekDatesEndingAt(busiDate);
      const weeklyDayLabels = weekDates.map((ymd) => {
        const dow = getUtcDayIndex(ymd);
        return DOW_LABELS[dow] ?? "";
      });
      const categories = weekDates.map((ymd, idx) => {
        const dayLabel = weeklyDayLabels[idx] ?? "";
        return `${dayLabel} ${formatShortDate(ymd)}`.trim();
      });

      const rawSeries = targetsWithData.map((target) => {
        const trend = trendDataByStoreKey[target.storeKey];
        const pointByDate = new Map(
          trend.daily.map((point) => [point.business_date, point]),
        );

        const values = weekDates.map((ymd) => {
          const point = pointByDate.get(ymd);
          if (!point) return null;
          return trendMetric === "labor_pct_net_sales"
            ? point.labor_pct_net_sales
            : point.orders_per_labor_hour;
        });

        return {
          storeKey: target.storeKey,
          storeName: target.storeName,
          name: `${target.storeName} (${target.storeKey})`,
          data: values,
        };
      });

      const excludedByStore = new Map<string, ExcludedStoreDetail>();
      let excludedZeroCount = 0;
      const contributorCounts = categories.map(
        (_, idx) =>
          rawSeries.filter((storeSeries) => {
            const value = storeSeries.data[idx];
            return value !== null && Number.isFinite(value) && value > 0;
          }).length,
      );
      const series = shouldAverageSeries
        ? [
            {
              name: `Available-data average (${targetsWithData.length} stores)`,
              data: categories.map((_, idx) => {
                const values: number[] = [];
                for (const storeSeries of rawSeries) {
                  const v = storeSeries.data[idx];
                  if (v === null || !Number.isFinite(v)) continue;
                  if (v <= 0) {
                    const current = excludedByStore.get(storeSeries.storeKey);
                    excludedByStore.set(storeSeries.storeKey, {
                      storeKey: storeSeries.storeKey,
                      storeName: storeSeries.storeName,
                      excludedPoints: (current?.excludedPoints ?? 0) + 1,
                      reason:
                        "Labor metric was 0.00 while sales was > 0, so excluded from average.",
                    });
                    excludedZeroCount += 1;
                    continue;
                  }
                  values.push(v);
                }
                if (values.length === 0) return null;
                return values.reduce((sum, v) => sum + v, 0) / values.length;
              }),
            },
          ]
        : rawSeries;

      const pointCount = series.reduce(
        (sum, s) => sum + s.data.filter((v) => v !== null).length,
        0,
      );

      const excludedStores = Array.from(excludedByStore.values()).sort(
        (a, b) => {
          if (b.excludedPoints !== a.excludedPoints) {
            return b.excludedPoints - a.excludedPoints;
          }
          return a.storeName.localeCompare(b.storeName);
        },
      );

      return {
        categories,
        series,
        pointCount,
        rangeStart: weekDates[0] ?? null,
        rangeEnd: weekDates[weekDates.length - 1] ?? null,
        excludedZeroCount,
        excludedStores,
        weeklyDayLabels,
        contributorCounts,
        expectedContributors: trendTargets.length,
      };
    }

    const categories = MON_SUN_LABELS;
    const monSunDowOrder = [1, 2, 3, 4, 5, 6, 0];
    const rawSeries = targetsWithData.map((target) => {
      const trend = trendDataByStoreKey[target.storeKey];
      const pointByDow = new Map(
        trend.byDayOfWeek.map((point) => [point.day_of_week, point]),
      );
      const values = monSunDowOrder.map((dow) => {
        const point = pointByDow.get(dow);
        if (!point) return null;
        return trendMetric === "labor_pct_net_sales"
          ? point.avg_labor_pct_net_sales
          : point.avg_orders_per_labor_hour;
      });

      return {
        storeKey: target.storeKey,
        storeName: target.storeName,
        name: `${target.storeName} (${target.storeKey})`,
        data: values,
      };
    });

    const excludedByStore = new Map<string, ExcludedStoreDetail>();
    let excludedZeroCount = 0;
    const contributorCounts = categories.map(
      (_, idx) =>
        rawSeries.filter((storeSeries) => {
          const value = storeSeries.data[idx];
          return value !== null && Number.isFinite(value) && value > 0;
        }).length,
    );
    const series = shouldAverageSeries
      ? [
          {
            name: `Available-data average (${targetsWithData.length} stores)`,
            data: categories.map((_, idx) => {
              const values: number[] = [];
              for (const storeSeries of rawSeries) {
                const v = storeSeries.data[idx];
                if (v === null || !Number.isFinite(v)) continue;
                if (v <= 0) {
                  const current = excludedByStore.get(storeSeries.storeKey);
                  excludedByStore.set(storeSeries.storeKey, {
                    storeKey: storeSeries.storeKey,
                    storeName: storeSeries.storeName,
                    excludedPoints: (current?.excludedPoints ?? 0) + 1,
                    reason:
                      "Labor metric was 0.00 while sales was > 0, so excluded from average.",
                  });
                  excludedZeroCount += 1;
                  continue;
                }
                values.push(v);
              }
              if (values.length === 0) return null;
              return values.reduce((sum, v) => sum + v, 0) / values.length;
            }),
          },
        ]
      : rawSeries;

    const pointCount = series.reduce(
      (sum, s) => sum + s.data.filter((v) => v !== null).length,
      0,
    );

    const starts = targetsWithData
      .map((target) => trendDataByStoreKey[target.storeKey]?.startDate)
      .filter((v): v is string => Boolean(v));
    const ends = targetsWithData
      .map((target) => trendDataByStoreKey[target.storeKey]?.asOf)
      .filter((v): v is string => Boolean(v));

    const excludedStores = Array.from(excludedByStore.values()).sort((a, b) => {
      if (b.excludedPoints !== a.excludedPoints) {
        return b.excludedPoints - a.excludedPoints;
      }
      return a.storeName.localeCompare(b.storeName);
    });

    return {
      categories,
      series,
      pointCount,
      rangeStart: starts.length > 0 ? starts.sort()[0] : null,
      rangeEnd: ends.length > 0 ? ends.sort()[ends.length - 1] : null,
      excludedZeroCount,
      excludedStores,
      weeklyDayLabels: [] as string[],
      contributorCounts,
      expectedContributors: trendTargets.length,
    };
  }, [
    busiDate,
    shouldAverageSeries,
    trendDataByStoreKey,
    trendMetric,
    trendTargets,
    trendView,
  ]);

  const trendChartOptions = useMemo(() => {
    const manyStores = trendPrepared.series.length > 3;

    return {
      chart: {
        type: "line",
        toolbar: { show: false },
        zoom: { enabled: false },
        background: "transparent",
        animations: {
          enabled: false,
          animateGradually: { enabled: false },
          dynamicAnimation: { enabled: false },
        },
      },
      colors: TREND_COLORS,
      dataLabels: { enabled: false },
      stroke: {
        curve: "smooth" as const,
        width: 2.5,
      },
      markers: {
        size: 3,
        hover: { size: 5 },
      },
      plotOptions: {
        line: {
          isSlopeChart: false,
        },
      },
      legend: {
        show: true,
        position: "top" as const,
        horizontalAlign: "left" as const,
        fontSize: "11px",
      },
      xaxis: {
        categories: trendPrepared.categories,
        labels: {
          rotate: manyStores && trendView === "weekly" ? -25 : 0,
          style: {
            colors: "#6e829f",
            fontSize: "11px",
          },
        },
      },
      yaxis: {
        title: {
          text: trendMeta.yAxisTitle,
          style: {
            color: "#6e829f",
            fontSize: "11px",
          },
        },
        labels: {
          style: { colors: "#6e829f" },
          formatter: (val: number) => trendMeta.formatter(val),
        },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.12)",
        strokeDashArray: 4,
      },
      tooltip: {
        theme: "dark",
        shared: true,
        intersect: false,
        y: {
          formatter: (val: number) => trendMeta.formatter(val),
        },
      },
      noData: {
        text: "No trend data",
      },
    };
  }, [
    trendMeta,
    trendPrepared.categories,
    trendPrepared.series.length,
    trendView,
  ]);

  const trendHeaderLabel = useMemo(() => {
    if (storeFilterKey === "all") {
      if (shouldAverageSeries) {
        return `All Stores (${trendTargets.length}) • Available-data average`;
      }
      return `All Stores (${trendTargets.length})`;
    }
    const only = trendTargets[0];
    if (!only) return "Store";
    return `${only.storeName} (${only.storeKey})`;
  }, [shouldAverageSeries, storeFilterKey, trendTargets]);

  const trendGeneratedAt = useMemo(() => {
    const values = Object.values(trendDataByStoreKey)
      .map((v) => v.generatedAt)
      .filter((v): v is string => Boolean(v));
    if (values.length === 0) return null;
    return values.sort()[values.length - 1];
  }, [trendDataByStoreKey]);

  return (
    <Fragment>
      <Seo title={`${brandLabel} Labor Report`} />

      {reportLoading ? (
        <span className="visually-hidden" role="status">
          Loading {brandLabel} labor report.
        </span>
      ) : null}

      <Row className="mb-3 pt-3">
        <Col xl={12}>
          <Card className={`custom-card ${styles.heroCard}`}>
            <Card.Body className={styles.heroBody}>
              <div className={styles.heroCopy}>
                <span className={styles.eyebrow}>Labor intelligence</span>
                <h1>{brandLabel} Labor</h1>
                <p>
                  Daily labor efficiency with reliability-aware store coverage.
                </p>
              </div>
              <div className={styles.filters}>
                <div className={styles.filterField}>
                  <Form.Label className="mb-1">Business Date</Form.Label>
                  <Form.Control
                    type="date"
                    value={busiDate}
                    onChange={(event) => {
                      const nextDate = event.target.value;
                      if (nextDate) {
                        setLoadingLabor(loadingStores || stores.length > 0);
                      } else {
                        laborRequestId.current += 1;
                        setLoadingLabor(false);
                        setLoadedLaborDate(null);
                        setRowsByStoreKey({});
                        setServerQualitySummary(undefined);
                        setError(null);
                      }
                      setBusiDate(nextDate);
                    }}
                  />
                </div>
                <div className={styles.filterFieldStore}>
                  <Form.Label className="mb-1">Report Scope</Form.Label>
                  <Form.Select
                    value={storeFilterKey}
                    onChange={(event) => {
                      setStoreFilterKey(event.target.value);
                      setStoreSearch("");
                    }}
                    disabled={loadingStores}
                  >
                    <option value="all">All Stores</option>
                    {stores.map((store) => (
                      <option
                        key={store.storeKey}
                        value={normalizeStoreKey(store.storeKey)}
                      >
                        {store.displayName} ({store.storeKey})
                      </option>
                    ))}
                  </Form.Select>
                </div>
              </div>
            </Card.Body>
            {error ? (
              <Alert variant="danger" className="mx-3 mb-3">
                {error}
              </Alert>
            ) : null}
          </Card>
        </Col>
      </Row>

      <Row className="g-3 mb-3">
        <Col xl={3} md={6}>
          <LaborSummaryCard
            icon="ri-time-line"
            label="Valid Labor Hours"
            value={reportReady ? formatNum(summary.totalHours, 2) : "—"}
            meta="Complete stores only"
            loading={reportLoading}
          />
        </Col>
        <Col xl={3} md={6}>
          <LaborSummaryCard
            icon="ri-money-dollar-circle-line"
            label="Valid Labor Cost"
            value={reportReady ? formatCurrency(summary.totalCost) : "—"}
            meta="Complete stores only"
            loading={reportLoading}
          />
        </Col>
        <Col xl={3} md={6}>
          <LaborSummaryCard
            icon="ri-percent-line"
            label={summary.avgLabel}
            value={reportReady ? formatPercent(summary.avgPct) : "—"}
            meta="Labor cost ÷ matched net sales"
            loading={reportLoading}
          />
        </Col>
        <Col xl={3} md={6}>
          <LaborSummaryCard
            icon="ri-shield-check-line"
            label="Data Coverage"
            value={
              reportReady
                ? `${summary.validCount}/${summary.expectedCount}`
                : "—"
            }
            meta={
              reportReady
                ? `${summary.missingCount + summary.suspectCount} ${
                    summary.missingCount + summary.suspectCount === 1
                      ? "needs"
                      : "need"
                  } attention${
                    summary.unsupportedCount > 0
                      ? ` · ${summary.unsupportedCount} unavailable`
                      : ""
                  }`
                : "Awaiting validation"
            }
            loading={reportLoading}
            info={
              reportReady ? (
                <CoverageSummaryInfo
                  expectedCount={summary.expectedCount}
                  validCount={summary.validCount}
                  missingCount={summary.missingCount}
                  suspectCount={summary.suspectCount}
                  unsupportedCount={summary.unsupportedCount}
                />
              ) : null
            }
          />
        </Col>
      </Row>

      <Row>
        <Col xl={12}>
          <Card className="custom-card">
            <Card.Header className={styles.tableHeader}>
              <div className={styles.tableHeaderCopy}>
                <Card.Title className="mb-1">Store Labor Detail</Card.Title>
                <span className="text-muted fs-12">
                  Complete data stays first. Select Store or a metric heading to
                  sort; hover a status for validation details.
                </span>
              </div>
              <div className={styles.tableTools}>
                <div className={styles.storeSearch}>
                  <i className="ri-search-line" aria-hidden="true" />
                  <Form.Control
                    type="search"
                    value={storeSearch}
                    onChange={(event) => setStoreSearch(event.target.value)}
                    className={styles.storeSearchInput}
                    placeholder="Search name or store #"
                    aria-label="Search labor stores by name or store number"
                    aria-controls={`${brandKey}-labor-store-table`}
                    disabled={reportLoading || !reportReady}
                  />
                  {storeSearch ? (
                    <button
                      type="button"
                      className={styles.clearSearch}
                      onClick={() => setStoreSearch("")}
                      aria-label="Clear store search"
                    >
                      <i className="ri-close-line" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <span className={styles.storeCount} aria-live="polite">
                  {reportLoading
                    ? "Loading"
                    : reportReady
                      ? storeSearch.trim()
                        ? `${tableRows.length} of ${filteredRows.length} ${
                            filteredRows.length === 1 ? "store" : "stores"
                          }`
                        : `${filteredRows.length} ${
                            filteredRows.length === 1 ? "store" : "stores"
                          }`
                      : "Unavailable"}
                </span>
              </div>
            </Card.Header>
            <Card.Body className="p-0" aria-busy={reportLoading}>
              <div className={styles.tableWrap}>
                <Table
                  id={`${brandKey}-labor-store-table`}
                  hover
                  className={`mb-0 ${styles.laborTable}`}
                >
                  <thead>
                    <tr>
                      <LaborSortHeader
                        label="Store"
                        sortKey="store"
                        sort={laborSort}
                        onSort={handleLaborSort}
                      />
                      <th scope="col">Data Quality</th>
                      <LaborSortHeader
                        label="Labor Hours"
                        sortKey="laborHours"
                        sort={laborSort}
                        onSort={handleLaborSort}
                        align="end"
                      />
                      <LaborSortHeader
                        label="Labor Cost"
                        sortKey="laborCost"
                        sort={laborSort}
                        onSort={handleLaborSort}
                        align="end"
                      />
                      <LaborSortHeader
                        label="Labor % Net Sales"
                        sortKey="laborPctNetSales"
                        sort={laborSort}
                        onSort={handleLaborSort}
                        align="end"
                      />
                      <LaborSortHeader
                        label="Sales / Labor Hr"
                        sortKey="salesPerLaborHour"
                        sort={laborSort}
                        onSort={handleLaborSort}
                        align="end"
                      />
                      <LaborSortHeader
                        label="Orders / Labor Hr"
                        sortKey="ordersPerLaborHour"
                        sort={laborSort}
                        onSort={handleLaborSort}
                        align="end"
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {reportLoading ? <LaborTableSkeleton /> : null}
                    {!reportLoading && reportReady
                      ? tableRows.map((row) => (
                          <tr
                            key={row.storeKey}
                            className={
                              laborRowSortRank(row) === 0
                                ? undefined
                                : styles.limitedRow
                            }
                          >
                            <td>
                              <div className="fw-medium">{row.storeName}</div>
                              <div className="text-muted fs-12">
                                Store #{row.storeKey}
                              </div>
                            </td>
                            <td>
                              <LaborQualityIndicator row={row} />
                            </td>
                            <td className={styles.metricCell}>
                              {formatNum(row.laborHours, 2)}
                            </td>
                            <td className={styles.metricCell}>
                              {formatCurrency(row.laborCost)}
                            </td>
                            <td className={styles.metricCell}>
                              {formatPercent(row.laborPctNetSales)}
                            </td>
                            <td className={styles.metricCell}>
                              {formatCurrency(row.salesPerLaborHour)}
                            </td>
                            <td className={styles.metricCell}>
                              {formatNum(row.ordersPerLaborHour, 2)}
                            </td>
                          </tr>
                        ))
                      : null}
                    {!reportLoading && tableRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="text-center text-muted py-5">
                          {!reportReady && error
                            ? "Labor data could not be loaded for this date."
                            : storeSearch.trim()
                              ? `No stores match “${storeSearch.trim()}”.`
                              : "No labor rows matched the current date or scope."}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Row className="mt-3">
        <Col xl={12}>
          <Card className="custom-card">
            <Card.Header className="d-flex flex-wrap justify-content-between align-items-center gap-2">
              <div>
                <Card.Title className="mb-0 fs-15">
                  Store Labor Trend
                </Card.Title>
                <div className="text-muted fs-12 mt-1">{trendHeaderLabel}</div>
              </div>
              <div className="d-flex flex-wrap align-items-center gap-2">
                <ButtonGroup size="sm">
                  <Button
                    variant={
                      trendView === "weekly" ? "primary" : "outline-secondary"
                    }
                    aria-pressed={trendView === "weekly"}
                    onClick={() => setTrendView("weekly")}
                  >
                    Week Graph
                  </Button>
                  <Button
                    variant={
                      trendView === "dow" ? "primary" : "outline-secondary"
                    }
                    aria-pressed={trendView === "dow"}
                    onClick={() => setTrendView("dow")}
                  >
                    Historic by Day
                  </Button>
                </ButtonGroup>
                <ButtonGroup size="sm">
                  <Button
                    variant={
                      trendMetric === "labor_pct_net_sales"
                        ? "primary"
                        : "outline-secondary"
                    }
                    aria-pressed={trendMetric === "labor_pct_net_sales"}
                    onClick={() => setTrendMetric("labor_pct_net_sales")}
                  >
                    Labor Cost / Net Sales
                  </Button>
                  <Button
                    variant={
                      trendMetric === "orders_per_labor_hour"
                        ? "primary"
                        : "outline-secondary"
                    }
                    aria-pressed={trendMetric === "orders_per_labor_hour"}
                    onClick={() => setTrendMetric("orders_per_labor_hour")}
                  >
                    Orders / Labor Hr
                  </Button>
                </ButtonGroup>
              </div>
            </Card.Header>
            <Card.Body aria-busy={reportLoading || trendLoading}>
              {reportLoading || trendLoading ? (
                <LaborChartSkeleton />
              ) : trendError ? (
                <Alert variant="warning" className="mb-0">
                  {trendError}
                </Alert>
              ) : trendTargets.length === 0 ? (
                <div className="text-muted">
                  No stores available for trend on this date/filter.
                </div>
              ) : trendPrepared.pointCount === 0 ? (
                <Alert variant="warning" className="mb-0">
                  No trend points matched this selection. Days where sales are
                  missing, no-data, or zero are excluded.
                </Alert>
              ) : (
                <>
                  <SpkApexcharts
                    chartOptions={trendChartOptions}
                    chartSeries={trendPrepared.series}
                    type="line"
                    width="100%"
                    height={360}
                  />
                  {trendView === "weekly" ? (
                    <div className="mt-2 text-muted fs-12">
                      Days (last 7): {trendPrepared.weeklyDayLabels.join(" • ")}
                    </div>
                  ) : null}
                  {shouldAverageSeries ? (
                    <div className="mt-2 text-muted fs-12">
                      Diagnostic available-data average: incomplete stores
                      contribute only on days with positive sales and valid
                      positive labor. Official scorecard benchmarks still use
                      complete eligible stores only.
                    </div>
                  ) : null}
                  {shouldAverageSeries &&
                  trendPrepared.excludedZeroCount > 0 ? (
                    <div className="mt-1 text-danger fs-12">
                      Excluded {trendPrepared.excludedZeroCount} zero-value
                      labor points from average.
                    </div>
                  ) : null}
                  {shouldAverageSeries &&
                  trendPrepared.excludedStores.length > 0 ? (
                    <details className="mt-1">
                      <summary className="text-danger fs-12">
                        Click more for excluded stores and reason
                      </summary>
                      <ul className="mb-0 mt-2 text-danger fs-12">
                        {trendPrepared.excludedStores.map((store) => (
                          <li key={store.storeKey}>
                            {store.storeName} ({store.storeKey}) —{" "}
                            {store.excludedPoints} excluded point
                            {store.excludedPoints === 1 ? "" : "s"}.{" "}
                            {store.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  <div className="mt-2 text-muted fs-12">
                    Range: <strong>{trendPrepared.rangeStart ?? "-"}</strong> to{" "}
                    <strong>{trendPrepared.rangeEnd ?? "-"}</strong>
                    <span className="mx-2">•</span>
                    Points: <strong>{trendPrepared.pointCount}</strong>
                    <span className="mx-2">•</span>
                    Generated:{" "}
                    <strong>{formatTimestamp(trendGeneratedAt)}</strong>
                  </div>
                  {trendPrepared.contributorCounts.length > 0 ? (
                    <div className="mt-1 text-muted fs-12">
                      Valid contributors by point:{" "}
                      <strong>
                        {Math.min(...trendPrepared.contributorCounts)}–
                        {Math.max(...trendPrepared.contributorCounts)}/
                        {trendPrepared.expectedContributors}
                      </strong>
                      . Missing observations and unverified zeros remain gaps
                      and are not converted to zero.
                    </div>
                  ) : null}
                </>
              )}
            </Card.Body>
          </Card>
        </Col>
      </Row>
    </Fragment>
  );
}

export function RustyPlumLaborDashboard() {
  return <PlumLaborDashboard brandKey="rusty_taco" />;
}

export function DunnPlumLaborDashboard() {
  return <PlumLaborDashboard brandKey="dunn_brothers" />;
}

export default RustyPlumLaborDashboard;
