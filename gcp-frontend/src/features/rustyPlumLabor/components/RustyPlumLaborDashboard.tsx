import dynamic from "next/dynamic";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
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
import { fetchStores, type Store } from "@/src/lib/api/stores";

import type {
  MetricReliability,
  MetricReliabilityStatus,
} from "../../dataQuality/types";

import {
  getRustyPlumLaborTrend,
  runRustyPlumDailyLaborReport,
} from "../api/rustyPlumLaborApi";
import type {
  RustyPlumDailyLaborStoreRow,
  RustyPlumDailyLaborReportResponse,
  RustyPlumLaborTrendResponse,
} from "../api/types";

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

type RustyStoreOption = {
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
  status: MetricReliabilityStatus;
  reason: string;
  source: string | null;
  freshThroughDate: string | null;
  reliability: MetricReliability | null;
  laborHours: number | null;
  laborCost: number | null;
  laborPctNetSales: number | null;
  guestPerLaborHour: number | null;
  ordersPerLaborHour: number | null;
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

export default function RustyPlumLaborDashboard() {
  const [busiDate, setBusiDate] = useState(defaultBusiDate());
  const [stores, setStores] = useState<RustyStoreOption[]>([]);
  const [rowsByStoreKey, setRowsByStoreKey] = useState<
    Record<string, RustyPlumDailyLaborStoreRow>
  >({});
  const [serverQualitySummary, setServerQualitySummary] =
    useState<RustyPlumDailyLaborReportResponse["qualitySummary"]>();
  const [storeFilterKey, setStoreFilterKey] = useState("all");
  const [loadingStores, setLoadingStores] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [trendView, setTrendView] = useState<TrendView>("weekly");
  const [trendMetric, setTrendMetric] = useState<TrendMetric>(
    "labor_pct_net_sales",
  );
  const [trendDataByStoreKey, setTrendDataByStoreKey] = useState<
    Record<string, RustyPlumLaborTrendResponse>
  >({});
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);

  const loadStores = useCallback(async () => {
    setLoadingStores(true);
    try {
      const list = await fetchStores("rusty_taco");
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
        .filter((x): x is RustyStoreOption => x !== null)
        .sort((a, b) => a.idNum - b.idNum);
      setStores(parsed);
    } finally {
      setLoadingStores(false);
    }
  }, []);

  const loadLabor = useCallback(
    async (targetDate: string, targetStores: RustyStoreOption[]) => {
      if (!targetDate) return;
      setError(null);
      try {
        const resp = await runRustyPlumDailyLaborReport(
          targetDate,
          targetStores.map((s) => s.idNum),
        );
        const nextMap: Record<string, RustyPlumDailyLaborStoreRow> = {};
        for (const row of resp.stores ?? []) {
          const key = normalizeStoreKey(row.store_id);
          if (!key) continue;
          nextMap[key] = row;
        }
        setRowsByStoreKey(nextMap);
        setServerQualitySummary(resp.qualitySummary);
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(detail);
      }
    },
    [],
  );

  useEffect(() => {
    void loadStores();
  }, [loadStores]);

  useEffect(() => {
    if (stores.length === 0) return;
    void loadLabor(busiDate, stores);
  }, [busiDate, loadLabor, stores]);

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
          guestPerLaborHour: allowValues
            ? parseNum(row?.guest_per_labor_hour)
            : null,
          ordersPerLaborHour: allowValues
            ? parseNum(row?.orders_per_labor_hour)
            : null,
        };
      })
      .sort((a, b) => Number(a.storeKey) - Number(b.storeKey));
  }, [rowsByStoreKey, stores]);

  const filteredRows = useMemo(() => {
    if (storeFilterKey === "all") return displayRows;
    return displayRows.filter((row) => row.storeKey === storeFilterKey);
  }, [displayRows, storeFilterKey]);

  useEffect(() => {
    if (storeFilterKey === "all") return;
    if (!displayRows.some((row) => row.storeKey === storeFilterKey)) {
      setStoreFilterKey("all");
    }
  }, [displayRows, storeFilterKey]);

  const summary = useMemo(() => {
    const withData = filteredRows.filter((r) => r.status === "complete");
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
          (row) => row.status === "missing" || row.status === "insufficient",
        ).length,
      suspectCount:
        usingFleetSummary?.suspectZeroStores ??
        filteredRows.filter((row) => row.status === "suspect_zero").length,
      unsupportedCount:
        usingFleetSummary?.unsupportedStores ??
        filteredRows.filter(
          (row) =>
            row.status === "not_supported" || row.status === "not_connected",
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

  const storeIdByStoreKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const store of stores) {
      map.set(normalizeStoreKey(store.storeKey), store.idNum);
    }
    return map;
  }, [stores]);

  const trendTargets = useMemo<TrendTarget[]>(() => {
    const sourceRows =
      storeFilterKey === "all"
        ? displayRows
        : displayRows.filter((row) => row.storeKey === storeFilterKey);

    return sourceRows
      .map((row) => {
        const storeIdNum = storeIdByStoreKey.get(row.storeKey);
        if (!storeIdNum) return null;
        return {
          storeIdNum,
          storeKey: row.storeKey,
          storeName: row.storeName,
        };
      })
      .filter((row): row is TrendTarget => row !== null);
  }, [displayRows, storeFilterKey, storeIdByStoreKey]);

  const shouldAverageSeries = useMemo(
    () => storeFilterKey === "all" && trendTargets.length > 5,
    [storeFilterKey, trendTargets.length],
  );

  useEffect(() => {
    if (trendTargets.length === 0) {
      setTrendDataByStoreKey({});
      setTrendError(null);
      setTrendLoading(false);
      return;
    }

    let cancelled = false;

    const loadTrend = async () => {
      setTrendLoading(true);
      setTrendError(null);
      const settled = await Promise.allSettled(
        trendTargets.map((target) =>
          getRustyPlumLaborTrend(target.storeIdNum, busiDate, 180),
        ),
      );
      if (cancelled) return;

      const nextByStoreKey: Record<string, RustyPlumLaborTrendResponse> = {};
      const failedStores: string[] = [];

      settled.forEach((result, idx) => {
        const target = trendTargets[idx];
        if (!target) return;
        if (result.status === "fulfilled") {
          nextByStoreKey[target.storeKey] = result.value;
        } else {
          failedStores.push(`${target.storeName} (${target.storeKey})`);
        }
      });

      setTrendDataByStoreKey(nextByStoreKey);
      if (failedStores.length > 0) {
        const preview = failedStores.slice(0, 3).join(", ");
        const suffix =
          failedStores.length > 3 ? ` +${failedStores.length - 3} more` : "";
        setTrendError(`Could not load trend for: ${preview}${suffix}`);
      } else {
        setTrendError(null);
      }
      setTrendLoading(false);
    };

    void loadTrend();

    return () => {
      cancelled = true;
    };
  }, [busiDate, trendTargets]);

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
              name: `Average (${targetsWithData.length} stores)`,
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
            name: `Average (${targetsWithData.length} stores)`,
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
        return `All Stores (${trendTargets.length}) • Average`;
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
      <Seo title="Plum Labor Report" />

      <Row className="mb-3 pt-3">
        <Col xl={12}>
          <Card className="custom-card">
            <Card.Body>
              <div className="d-flex flex-wrap align-items-end gap-3">
                <div>
                  <Form.Label className="mb-1">Business Date</Form.Label>
                  <Form.Control
                    type="date"
                    value={busiDate}
                    onChange={(e) => setBusiDate(e.target.value)}
                    style={{ minWidth: 170 }}
                  />
                </div>
                <div>
                  <Form.Label className="mb-1">Store Filter</Form.Label>
                  <Form.Select
                    value={storeFilterKey}
                    onChange={(e) => setStoreFilterKey(e.target.value)}
                    style={{ minWidth: 260 }}
                  >
                    <option value="all">All Stores</option>
                    {displayRows.map((row) => (
                      <option key={row.storeKey} value={row.storeKey}>
                        {row.storeName} ({row.storeKey})
                      </option>
                    ))}
                  </Form.Select>
                </div>
              </div>
              {error ? (
                <Alert variant="danger" className="mt-3 mb-0">
                  {error}
                </Alert>
              ) : null}
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Row className="mb-3">
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">Expected Stores</div>
              <div className="fs-20 fw-semibold">{summary.expectedCount}</div>
            </Card.Body>
          </Card>
        </Col>
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">Valid Stores</div>
              <div className="fs-20 fw-semibold text-success">
                {summary.validCount}/{summary.expectedCount}
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">Needs Attention</div>
              <div className="fs-20 fw-semibold text-danger">
                {summary.missingCount + summary.suspectCount}
              </div>
              <div className="text-muted fs-11">
                {summary.missingCount} missing/incomplete ·{" "}
                {summary.suspectCount} suspect
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">Valid Labor Hours</div>
              <div className="fs-20 fw-semibold">
                {formatNum(summary.totalHours, 2)}
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">Valid Labor Cost</div>
              <div className="fs-20 fw-semibold">
                {formatCurrency(summary.totalCost)}
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col xl={2} md={4} sm={6}>
          <Card className="custom-card">
            <Card.Body>
              <div className="text-muted fs-12">{summary.avgLabel}</div>
              <div className="fs-20 fw-semibold">
                {formatPercent(summary.avgPct)}
              </div>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      {summary.unsupportedCount > 0 ? (
        <Alert variant="secondary">
          {summary.unsupportedCount} selected store
          {summary.unsupportedCount === 1 ? " is" : "s are"} not connected, not
          supported, or not applicable for labor. They are not counted as
          missing and do not contribute zero values.
        </Alert>
      ) : null}

      <Row>
        <Col xl={12}>
          <Card className="custom-card">
            <Card.Header>
              <Card.Title>Store Labor Detail</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              <Table responsive hover className="mb-0 text-nowrap">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Status</th>
                    <th>Expected Source</th>
                    <th>Labor Hours</th>
                    <th>Labor Cost</th>
                    <th>Labor % Net Sales</th>
                    <th>Guest / Labor Hr</th>
                    <th>Orders / Labor Hr</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => (
                    <tr key={row.storeKey}>
                      <td>
                        <div className="fw-medium">{row.storeName}</div>
                        <div className="text-muted fs-12">
                          Store #{row.storeKey}
                        </div>
                      </td>
                      <td>
                        <Badge bg={laborStatusVariant(row.status)}>
                          {laborStatusLabel(row.status)}
                        </Badge>
                        <div
                          className="text-muted fs-11 mt-1 text-wrap"
                          style={{ maxWidth: 260 }}
                        >
                          {row.reason}
                        </div>
                      </td>
                      <td>
                        {sourceLabel(row.source)}
                        <div className="text-muted fs-11">
                          Through {row.freshThroughDate ?? "-"}
                        </div>
                      </td>
                      <td>{formatNum(row.laborHours, 2)}</td>
                      <td>{formatCurrency(row.laborCost)}</td>
                      <td>{formatPercent(row.laborPctNetSales)}</td>
                      <td>{formatNum(row.guestPerLaborHour, 2)}</td>
                      <td>{formatNum(row.ordersPerLaborHour, 2)}</td>
                    </tr>
                  ))}
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="text-center text-muted py-4">
                        {loadingStores
                          ? "Loading stores..."
                          : "No labor rows matched the current date/filter."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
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
                    onClick={() => setTrendView("weekly")}
                  >
                    Week Graph
                  </Button>
                  <Button
                    variant={
                      trendView === "dow" ? "primary" : "outline-secondary"
                    }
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
                    onClick={() => setTrendMetric("orders_per_labor_hour")}
                  >
                    Orders / Labor Hr
                  </Button>
                </ButtonGroup>
              </div>
            </Card.Header>
            <Card.Body>
              {trendTargets.length === 0 ? (
                <div className="text-muted">
                  No stores available for trend on this date/filter.
                </div>
              ) : trendLoading ? (
                <div className="d-flex align-items-center gap-2 text-muted">
                  <Spinner size="sm" /> Loading trend...
                </div>
              ) : trendPrepared.pointCount === 0 ? (
                <Alert variant="warning" className="mb-0">
                  No trend points matched this selection. Days where sales are
                  missing, no-data, or zero are excluded.
                </Alert>
              ) : (
                <>
                  {trendError ? (
                    <Alert variant="warning" className="mb-3">
                      {trendError}
                    </Alert>
                  ) : null}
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
                      Showing average line because more than 5 stores are
                      selected.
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
                      . Missing and suspect-zero observations remain gaps and
                      are not converted to zero.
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
