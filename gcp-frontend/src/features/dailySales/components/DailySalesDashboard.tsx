import type { ExistingSalesProps } from "@/src/features/mooyahSales/createSalesPage";
import React, { useState, useMemo, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import Flatpickr from "react-flatpickr";
import type { Options } from "flatpickr/dist/types/options";
import {
  Card,
  Col,
  Row,
  ButtonGroup,
  Button,
  Dropdown,
  Form,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";

import KPICard from "./KPICard";
import TimeHorizonGrid from "./TimeHorizonGrid";
import SegmentTable from "./SegmentTable";
import DaypartSalesCard from "./DaypartSalesCard";
import Leaderboard from "./Leaderboard";
import {
  getRevCenterGroupId,
  getRevCenterColor,
  shouldDisplayRevCenter,
} from "../revCenters";
import {
  DUNN_REV_CENTER_HIERARCHY,
  RUSTY_REV_CENTER_HIERARCHY,
} from "../data/revCenterHierarchy";

import type {
  DailyDataPoint,
  KPIMetric,
  TimeHorizonData,
  StorePerformance,
  SalesChannelDatum,
  SegmentRow,
  DaypartSalesDatum,
  DaypartCoverage,
} from "../types";
import {
  dailyWidgets,
  mooyahDayparts,
  mooyahRevenueCenters,
  directory,
  loadFacts,
} from "../../mooyahSales/sharedSales";
import { fetchStores, type Store } from "../../../lib/api/stores";
import {
  analyticsBrandLabel,
  type AnalyticsBrand,
} from "../../../lib/api/analyticsBrands";
import {
  isDailySalesRequestReady,
  resolveRustyDailySalesSystemScope,
} from "../dailySalesStartup";
import {
  fetchDunnKpis,
  fetchDunnDailyTrend,
  fetchDunnTimeHorizons,
  fetchDunnLeaderboard,
  fetchDunnSalesChannels,
  fetchDunnSegments,
  fetchDunnDaypartSales,
} from "../../../lib/api/dunn";
import {
  fetchRustyKpis,
  fetchRustyDailyTrend,
  fetchRustyTimeHorizons,
  fetchRustyLeaderboard,
  fetchRustySalesChannels,
  fetchRustySegments,
  fetchRustyDaypartSales,
} from "../../../lib/api/rusty";

// Dynamic imports for chart components to avoid SSR issues
const SalesTrendChart = dynamic(() => import("./SalesTrendChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body style={{ height: 400 }}>
        <div className="daily-sales-skeleton daily-sales-skeleton--title mb-3" />
        <div className="daily-sales-skeleton daily-sales-skeleton--chart" />
      </Card.Body>
    </Card>
  ),
});

const SalesChannelChart = dynamic(() => import("./SalesChannelChart"), {
  ssr: false,
  loading: () => (
    <Card className="custom-card">
      <Card.Body style={{ height: 280 }}>
        <div className="daily-sales-skeleton daily-sales-skeleton--title mb-3" />
        <div className="daily-sales-skeleton daily-sales-skeleton--chart-sm" />
      </Card.Body>
    </Card>
  ),
});

const AS_OF_LOCK_TIMEZONE = "America/Los_Angeles";
const AS_OF_UNLOCK_HOUR = 9;
const DUNN_MIN_SELECTABLE_DATE_YMD = "2025-01-01";
const DUNN_DISABLED_DATE_TOOLTIP = "Dunn Brothers data begins January 1, 2025.";

/** Convert a Date to UTC YYYY-MM-DD */
function toYMDUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toYMDLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shiftYmdDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function ymdToLocalDate(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function ymdAndHourInTimezone(
  timeZone: string,
  now: Date = new Date(),
): { ymd: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  const hourRaw = parts.find((p) => p.type === "hour")?.value;
  const hour = Number.parseInt(hourRaw ?? "", 10);

  if (!year || !month || !day || !Number.isFinite(hour)) {
    throw new Error(`Failed to derive current date in timezone ${timeZone}`);
  }

  return { ymd: `${year}-${month}-${day}`, hour };
}

/** Max selectable "as of" date; yesterday unlocks at 9:00 AM America/Los_Angeles. */
function defaultAsOfDate(): Date {
  const nowLa = ymdAndHourInTimezone(AS_OF_LOCK_TIMEZONE);
  const shiftDays = nowLa.hour >= AS_OF_UNLOCK_HOUR ? -1 : -2;
  return ymdToLocalDate(shiftYmdDays(nowLa.ymd, shiftDays));
}

function clampSelectableDate(date: Date, minDateYmd?: string): Date {
  const maxDate = defaultAsOfDate();
  const minDate = minDateYmd ? ymdToLocalDate(minDateYmd) : null;

  if (minDate && date < minDate) {
    return minDate > maxDate ? maxDate : minDate;
  }
  if (date > maxDate) {
    return maxDate;
  }
  return date;
}

function aggregateRustySalesChannels(
  rows: SalesChannelDatum[],
): SalesChannelDatum[] {
  const grouped = new Map<string, SalesChannelDatum>();

  rows.forEach((row) => {
    if (!shouldDisplayRevCenter(row.revCenterId)) {
      return;
    }

    const groupId = getRevCenterGroupId(row.revCenterId);
    if (!groupId) {
      return;
    }

    const existing = grouped.get(groupId);
    if (existing) {
      existing.value += row.value;
      return;
    }

    grouped.set(groupId, {
      ...row,
      revCenterId: groupId,
      color: getRevCenterColor(groupId),
    });
  });

  return Array.from(grouped.values()).sort((a, b) => b.value - a.value);
}

function aggregateRustySegments(rows: SegmentRow[]): SegmentRow[] {
  const grouped = new Map<string, SegmentRow>();

  rows.forEach((row) => {
    if (!shouldDisplayRevCenter(row.revCenterId)) {
      return;
    }

    const groupId = getRevCenterGroupId(row.revCenterId);
    if (!groupId) {
      return;
    }

    const existing = grouped.get(groupId);
    if (existing) {
      const previousSales = existing.sales;
      const nextSales = previousSales + row.sales;

      existing.sales = nextSales;
      existing.traffic += row.traffic;
      existing.avgCheck =
        existing.traffic > 0 ? existing.sales / existing.traffic : 0;
      existing.compSales =
        nextSales > 0
          ? (existing.compSales * previousSales + row.compSales * row.sales) /
            nextSales
          : 0;
      return;
    }

    grouped.set(groupId, {
      ...row,
      segment: groupId,
      revCenterId: groupId,
    });
  });

  return Array.from(grouped.values()).sort((a, b) => b.sales - a.sales);
}

export default function DailySalesDashboard({
  brand: selectedBrandFilter,
  brands: accessibleBrands,
  onBrandChange,
}: ExistingSalesProps) {
  const [selectedDate, setSelectedDate] = useState<Date>(defaultAsOfDate);
  const [kpiTimeRange, setKpiTimeRange] = useState("1D");
  const [chartTimeRange, setChartTimeRange] = useState("1W");
  const [leaderboardTimeRange, setLeaderboardTimeRange] = useState("1W");

  // Brand/store filtering state
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [selectedFranchiseeId, setSelectedFranchiseeId] = useState("");
  const [selectedTag, setSelectedTag] = useState("");
  const [isMobileFilterView, setIsMobileFilterView] = useState(false);
  const [loadingStores, setLoadingStores] = useState(true);
  const [loadedStoresBrand, setLoadedStoresBrand] =
    useState<AnalyticsBrand | null>(null);

  // ── Live data state (KPIs + Purchase Activity) ──────────────────────────
  const [liveKpis, setLiveKpis] = useState<KPIMetric[]>([]);
  const [loadingKpis, setLoadingKpis] = useState(true);
  const [kpiError, setKpiError] = useState<string | null>(null);

  const [liveTrend, setLiveTrend] = useState<DailyDataPoint[]>([]);
  const [loadingTrend, setLoadingTrend] = useState(true);
  const [trendError, setTrendError] = useState<string | null>(null);

  // ── Live data state (remaining widgets) ─────────────────────────────────
  const [liveTimeHorizons, setLiveTimeHorizons] = useState<TimeHorizonData[]>(
    [],
  );
  const [loadingTimeHorizons, setLoadingTimeHorizons] = useState(true);
  const [timeHorizonsError, setTimeHorizonsError] = useState<string | null>(
    null,
  );

  const [liveTopPerformers, setLiveTopPerformers] = useState<
    StorePerformance[]
  >([]);
  const [liveBottomPerformers, setLiveBottomPerformers] = useState<
    StorePerformance[]
  >([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);

  const [liveSalesChannels, setLiveSalesChannels] = useState<
    SalesChannelDatum[]
  >([]);
  const [loadingSalesChannels, setLoadingSalesChannels] = useState(true);
  const [salesChannelsError, setSalesChannelsError] = useState<string | null>(
    null,
  );

  const [liveSegments, setLiveSegments] = useState<SegmentRow[]>([]);
  const [loadingSegments, setLoadingSegments] = useState(true);
  const [segmentsError, setSegmentsError] = useState<string | null>(null);

  const [liveDaypartSales, setLiveDaypartSales] = useState<DaypartSalesDatum[]>(
    [],
  );
  const [liveDaypartCoverage, setLiveDaypartCoverage] =
    useState<DaypartCoverage>();
  const [loadingDaypartSales, setLoadingDaypartSales] = useState(true);
  const [daypartSalesError, setDaypartSalesError] = useState<string | null>(
    null,
  );

  const mobileDateInputRef = useRef<Flatpickr | null>(null);

  const franchiseeOptions = useMemo(() => {
    const byId = new Map<string, string>();
    stores.forEach((store) => {
      if (store.plum_franchisees) {
        for (const group of store.plum_franchisees)
          byId.set(group.id, group.name);
        return;
      }
      const id = String(store.owner_franchisee_id ?? "").trim();
      if (!id) return;
      const name = store.franchisee_name?.trim() || `Franchisee ${id}`;
      byId.set(id, name);
    });
    return Array.from(byId.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [stores]);

  const allTags = useMemo(() => {
    const seen = new Set<string>();
    stores.forEach((s) => (s.tags ?? []).forEach((t) => t && seen.add(t)));
    return Array.from(seen).sort((a, b) => a.localeCompare(b));
  }, [stores]);

  const filteredStores = useMemo(() => {
    let result = stores;
    if (!isMobileFilterView && selectedFranchiseeId) {
      result = result.filter((store) =>
        store.plum_franchisees
          ? store.plum_franchisees.some(
              (group) => group.id === selectedFranchiseeId,
            )
          : String(store.owner_franchisee_id) === selectedFranchiseeId,
      );
    }
    if (selectedTag) {
      result = result.filter((store) =>
        (store.tags ?? []).includes(selectedTag),
      );
    }
    return result;
  }, [isMobileFilterView, selectedFranchiseeId, selectedTag, stores]);

  const isMooyah = selectedBrandFilter === "mooyah";
  const [mooyahFacts, setMooyahFacts] = useState<Awaited<
    ReturnType<typeof loadFacts>
  > | null>(null);
  const isRusty = selectedBrandFilter === "rusty_taco";
  const isDunn = selectedBrandFilter === "dunn_brothers";
  const rustySystemScope = resolveRustyDailySalesSystemScope({
    selectedStores,
    selectedFranchiseeId,
    selectedTag,
    isMobileFilterView,
  });

  const selectedStoreLabel = useMemo(() => {
    if (selectedStores.length !== 1) return "All Stores";
    const selectedStore = stores.find(
      (store) => store.store_key === selectedStores[0],
    );
    return selectedStore
      ? `${selectedStore.display_name} (${selectedStore.store_key})`
      : "All Stores";
  }, [selectedStores, stores]);

  // Derive storeIds for the API queries.
  // Specific store wins; otherwise franchisee filters scope to that franchisee.
  // Rusty detail rows use the active Plum report checklist loaded above;
  // the separate System scope retains historical sales in the unfiltered view.
  const selectedStoreIds: number[] | undefined = useMemo(() => {
    const idsFromStores = (storeList: Store[]) => {
      const ids = storeList
        .map((store) => parseInt(store.store_key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    };

    if (selectedStores.length > 0) {
      const ids = selectedStores
        .map((key) => parseInt(key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    }

    if (!isMobileFilterView && (selectedFranchiseeId || selectedTag)) {
      const ids = filteredStores
        .map((store) => parseInt(store.store_key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    }

    if (isRusty) {
      return idsFromStores(filteredStores);
    }

    return undefined;
  }, [
    filteredStores,
    isMobileFilterView,
    isRusty,
    selectedFranchiseeId,
    selectedTag,
    selectedStores,
  ]);

  const minSelectableDateYmd = isDunn
    ? DUNN_MIN_SELECTABLE_DATE_YMD
    : undefined;
  const effectiveSelectedDate = useMemo(
    () => clampSelectableDate(selectedDate, minSelectableDateYmd),
    [minSelectableDateYmd, selectedDate],
  );
  const asOf = useMemo(
    () => toYMDUtc(effectiveSelectedDate),
    [effectiveSelectedDate],
  );
  const maxSelectableDateYmd = toYMDUtc(defaultAsOfDate());
  const datePickerOptions = useMemo<Options>(
    () => ({
      mode: "single",
      dateFormat: "Y-m-d",
      allowInput: true,
      disableMobile: true,
      minDate: minSelectableDateYmd,
      maxDate: maxSelectableDateYmd,
      onDayCreate: (_dates, _dateString, _instance, dayElem) => {
        const day = dayElem as HTMLElement & { dateObj?: Date };
        if (
          day.classList.contains("today") &&
          day.classList.contains("flatpickr-disabled")
        ) {
          day.classList.remove("today");
        }

        if (
          minSelectableDateYmd &&
          day.dateObj &&
          toYMDLocal(day.dateObj) < minSelectableDateYmd
        ) {
          day.title = DUNN_DISABLED_DATE_TOOLTIP;
          day.setAttribute(
            "aria-label",
            `${day.getAttribute("aria-label") ?? "Disabled date"} - ${DUNN_DISABLED_DATE_TOOLTIP}`,
          );
        }
      },
    }),
    [maxSelectableDateYmd, minSelectableDateYmd],
  );

  const handleDateInput = (dates: Date[]) => {
    const next = dates[0];
    if (!next) return;
    setSelectedDate(
      clampSelectableDate(
        ymdToLocalDate(toYMDLocal(next)),
        minSelectableDateYmd,
      ),
    );
  };

  // ── Load accessible brands ──────────────────────────────────────────────
  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = window.matchMedia("(max-width: 767.98px)");
    const update = () => setIsMobileFilterView(query.matches);
    update();

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }

    query.addListener(update);
    return () => query.removeListener(update);
  }, []);

  // Load stores from the selected report brand.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const targetBrand = selectedBrandFilter;
    if (targetBrand === "mooyah") return;
    (async () => {
      try {
        setLoadingStores(true);
        setLoadedStoresBrand(null);
        const storesList = await fetchStores(targetBrand, {
          accessModule: "daily-sales",
          signal: controller.signal,
          rustyPlumChecklistOnly: targetBrand === "rusty_taco",
        });
        if (cancelled) return;
        setStores(storesList);
        setLoadedStoresBrand(targetBrand);
        setSelectedStores([]);
        setSelectedFranchiseeId("");
        setSelectedTag("");
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to load stores:", err);
        setStores([]);
        setLoadedStoresBrand(null);
      } finally {
        if (!cancelled) setLoadingStores(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedBrandFilter]);

  const dataRequestsReady = isDailySalesRequestReady({
    loadingBrands: false,
    loadingStores,
    selectedBrand: selectedBrandFilter,
    loadedStoresBrand,
  });

  useEffect(() => {
    if (
      selectedFranchiseeId &&
      !franchiseeOptions.some((option) => option.id === selectedFranchiseeId)
    ) {
      setSelectedFranchiseeId("");
    }
  }, [franchiseeOptions, selectedFranchiseeId]);

  useEffect(() => {
    if (selectedStores.length === 0) return;
    const visibleStoreKeys = new Set(
      filteredStores.map((store) => store.store_key),
    );
    const nextSelectedStores = selectedStores.filter((storeKey) =>
      visibleStoreKeys.has(storeKey),
    );
    if (nextSelectedStores.length !== selectedStores.length) {
      setSelectedStores(nextSelectedStores);
    }
  }, [filteredStores, selectedStores]);

  useEffect(() => {
    if (!isMooyah) return;
    const controller = new AbortController();
    setLoadingStores(true);
    setLoadingKpis(true);
    setLoadingTrend(true);
    setMooyahFacts(null);
    setKpiError(null);
    // A 53-week fiscal year needs all 371 days for the YTD comparison.
    loadFacts("daily", 371, asOf, controller.signal)
      .then((report) => {
        if (controller.signal.aborted) return;
        setStores(directory(report));
        setLoadedStoresBrand("mooyah");
        setMooyahFacts(report);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setKpiError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingStores(false);
          setLoadingKpis(false);
          setLoadingTrend(false);
        }
      });
    return () => controller.abort();
  }, [isMooyah, asOf]);
  useEffect(() => {
    if (!isMooyah || !mooyahFacts) return;
    const model = dailyWidgets(
      mooyahFacts,
      selectedStoreIds,
      kpiTimeRange,
      chartTimeRange,
      leaderboardTimeRange,
    );
    setLiveKpis(model.kpis);
    setLiveTrend(model.trend);
    setLiveTimeHorizons(model.horizons);
    const dayparts = mooyahDayparts(
      mooyahFacts,
      selectedStoreIds,
      kpiTimeRange,
    );
    setLiveDaypartSales(dayparts.data);
    setLiveDaypartCoverage(dayparts.coverage);
    setLiveTopPerformers(model.top);
    setLiveBottomPerformers(model.bottom);
    setLoadingTimeHorizons(false);
    setLoadingLeaderboard(false);
    setLoadingSalesChannels(false);
    setLoadingSegments(false);
    setLoadingDaypartSales(false);
  }, [
    isMooyah,
    mooyahFacts,
    selectedStoreIds,
    kpiTimeRange,
    chartTimeRange,
    leaderboardTimeRange,
  ]);
  const mooyahCenters = useMemo(
    () =>
      isMooyah && mooyahFacts
        ? mooyahRevenueCenters(mooyahFacts, selectedStoreIds, kpiTimeRange)
        : null,
    [isMooyah, mooyahFacts, selectedStoreIds, kpiTimeRange],
  );

  // ── Fetch KPIs from backend ─────────────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingKpis(true);
        setKpiError(null);
        const resp = isDunn
          ? await fetchDunnKpis({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyKpis({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
              systemScope: rustySystemScope,
              showMomosRating:
                Boolean(selectedFranchiseeId) ||
                Boolean(selectedTag) ||
                selectedStores.length > 0,
            });
        if (!cancelled) setLiveKpis(resp.kpis);
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[KPI fetch]", err);
        if (!cancelled) setKpiError(err.message ?? "Failed to load KPIs");
      } finally {
        if (!cancelled) setLoadingKpis(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    kpiTimeRange,
    selectedStoreIds,
    rustySystemScope,
    selectedFranchiseeId,
    selectedTag,
    selectedStores.length,
    isMooyah,
    dataRequestsReady,
    isDunn,
  ]);

  // ── Fetch daily trend from backend ──────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingTrend(true);
        setTrendError(null);
        const resp = isDunn
          ? await fetchDunnDailyTrend({
              signal: controller.signal,
              asOf,
              range: chartTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyDailyTrend({
              signal: controller.signal,
              asOf,
              range: chartTimeRange,
              storeIds: selectedStoreIds,
              systemScope: rustySystemScope,
            });
        if (!cancelled) setLiveTrend(resp.dailyTrend);
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[Trend fetch]", err);
        if (!cancelled) setTrendError(err.message ?? "Failed to load trend");
      } finally {
        if (!cancelled) setLoadingTrend(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    chartTimeRange,
    selectedStoreIds,
    rustySystemScope,
    isMooyah,
    dataRequestsReady,
    isDunn,
  ]);

  const formattedDate = effectiveSelectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // ── Fetch time horizons (PTD/QTD/YTD) from backend ─────────────────────
  useEffect(() => {
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingTimeHorizons(true);
        setTimeHorizonsError(null);
        const resp = isDunn
          ? await fetchDunnTimeHorizons({
              signal: controller.signal,
              asOf,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyTimeHorizons({
              signal: controller.signal,
              asOf,
              storeIds: selectedStoreIds,
              systemScope: rustySystemScope,
            });
        if (!cancelled) setLiveTimeHorizons(resp.timeHorizons);
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[TimeHorizons fetch]", err);
        if (!cancelled)
          setTimeHorizonsError(err.message ?? "Failed to load time horizons");
      } finally {
        if (!cancelled) setLoadingTimeHorizons(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    selectedStoreIds,
    rustySystemScope,
    dataRequestsReady,
    isDunn,
    isMooyah,
  ]);

  // ── Fetch leaderboard from backend ──────────────────────────────────────
  useEffect(() => {
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingLeaderboard(true);
        setLeaderboardError(null);
        const resp = isDunn
          ? await fetchDunnLeaderboard({
              signal: controller.signal,
              asOf,
              range: leaderboardTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyLeaderboard({
              signal: controller.signal,
              asOf,
              range: leaderboardTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveTopPerformers(resp.topPerformers);
          setLiveBottomPerformers(resp.bottomPerformers);
        }
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[Leaderboard fetch]", err);
        if (!cancelled)
          setLeaderboardError(err.message ?? "Failed to load leaderboard");
      } finally {
        if (!cancelled) setLoadingLeaderboard(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    leaderboardTimeRange,
    selectedStoreIds,
    dataRequestsReady,
    isDunn,
    isMooyah,
  ]);

  // ── Fetch sales channels from backend ───────────────────────────────────
  useEffect(() => {
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingSalesChannels(true);
        setSalesChannelsError(null);
        const resp = isDunn
          ? await fetchDunnSalesChannels({
              signal: controller.signal,
              asOf,
              storeIds: selectedStoreIds,
            })
          : await fetchRustySalesChannels({
              signal: controller.signal,
              asOf,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveSalesChannels(
            isDunn
              ? resp.salesChannels
              : aggregateRustySalesChannels(resp.salesChannels),
          );
        }
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[SalesChannels fetch]", err);
        if (!cancelled)
          setSalesChannelsError(err.message ?? "Failed to load sales channels");
      } finally {
        if (!cancelled) setLoadingSalesChannels(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [asOf, selectedStoreIds, dataRequestsReady, isDunn, isMooyah]);

  // ── Fetch segments from backend ─────────────────────────────────────────
  useEffect(() => {
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingSegments(true);
        setSegmentsError(null);
        const resp = isDunn
          ? await fetchDunnSegments({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustySegments({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveSegments(
            isDunn ? resp.segments : aggregateRustySegments(resp.segments),
          );
        }
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[Segments fetch]", err);
        if (!cancelled)
          setSegmentsError(err.message ?? "Failed to load segments");
      } finally {
        if (!cancelled) setLoadingSegments(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    kpiTimeRange,
    selectedStoreIds,
    dataRequestsReady,
    isDunn,
    isMooyah,
  ]);

  // ── Fetch daypart sales from backend ────────────────────────────────────
  useEffect(() => {
    if (isMooyah || !dataRequestsReady) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setLoadingDaypartSales(true);
        setDaypartSalesError(null);
        setLiveDaypartCoverage(undefined);
        const resp = isDunn
          ? await fetchDunnDaypartSales({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyDaypartSales({
              signal: controller.signal,
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveDaypartSales(resp.daypartSales);
          setLiveDaypartCoverage(resp.daypartCoverage);
        }
      } catch (err: any) {
        if (controller.signal.aborted) return;
        console.error("[DaypartSales fetch]", err);
        if (!cancelled) {
          setDaypartSalesError(err.message ?? "Failed to load daypart sales");
          setLiveDaypartCoverage(undefined);
        }
      } finally {
        if (!cancelled) setLoadingDaypartSales(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    asOf,
    kpiTimeRange,
    selectedStoreIds,
    dataRequestsReady,
    isDunn,
    isMooyah,
  ]);

  const KPI_TIME_RANGES = ["1D", "1W", "1M", "3M"];

  return (
    <div className="daily-sales-dashboard">
      <Seo title="Main Dashboard" />

      {/* Header Section */}
      <div className="daily-sales-header d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div className="daily-sales-header__title-block">
          <h1 className="page-title fw-semibold fs-20 mb-1">Main Dashboard</h1>
          <div className="daily-sales-header__date-row d-flex align-items-center gap-2 mt-1">
            <span className="daily-sales-header__date-label text-muted fs-13">
              {formattedDate}
            </span>
            <Flatpickr
              value={asOf}
              options={datePickerOptions}
              onChange={handleDateInput}
              style={{ width: "150px" }}
              className="form-control form-control-sm daily-sales-header__date-input border-opacity-50"
              aria-label="Select date"
              title={isDunn ? DUNN_DISABLED_DATE_TOOLTIP : undefined}
            />
            <button
              type="button"
              className="daily-sales-header__date-icon-btn"
              aria-label="Select date"
              title={isDunn ? DUNN_DISABLED_DATE_TOOLTIP : undefined}
              onClick={() => {
                mobileDateInputRef.current?.flatpickr.open();
              }}
            >
              <i className="ri-calendar-line" />
              <Flatpickr
                ref={mobileDateInputRef}
                value={asOf}
                options={datePickerOptions}
                onChange={handleDateInput}
                className="daily-sales-header__date-input-mobile"
                aria-label="Select date"
                title={isDunn ? DUNN_DISABLED_DATE_TOOLTIP : undefined}
              />
            </button>
          </div>
        </div>

        <div className="daily-sales-header__controls d-flex align-items-center gap-3 flex-wrap">
          <div className="daily-sales-header__selectors">
            {/* Restaurant (Brand) Dropdown - show only if user has >1 accessible brand */}
            {accessibleBrands.length > 1 ? (
              <Form.Select
                size="sm"
                aria-label="Brand"
                value={selectedBrandFilter ?? ""}
                onChange={(e) => {
                  const nextBrand = e.target.value as AnalyticsBrand;
                  if (!accessibleBrands.includes(nextBrand)) return;
                  setLoadingStores(true);
                  setLoadedStoresBrand(null);
                  onBrandChange(nextBrand);
                  setSelectedFranchiseeId("");
                  setSelectedStores([]);
                }}
                style={{ width: "200px" }}
                className="daily-sales-header__brand-select"
              >
                {accessibleBrands.map((brand) => (
                  <option key={brand} value={brand}>
                    {analyticsBrandLabel(brand)}
                  </option>
                ))}
              </Form.Select>
            ) : null}

            {!isMobileFilterView && franchiseeOptions.length > 1 ? (
              <Form.Select
                size="sm"
                value={selectedFranchiseeId}
                onChange={(e) => {
                  setSelectedFranchiseeId(e.target.value);
                  setSelectedStores([]);
                }}
                style={{ width: "220px" }}
                className="daily-sales-header__franchisee-select"
                disabled={loadingStores}
              >
                <option value="">All Franchisees</option>
                {franchiseeOptions.map((franchisee) => (
                  <option key={franchisee.id} value={franchisee.id}>
                    {franchisee.name}
                  </option>
                ))}
              </Form.Select>
            ) : null}

            {!isMobileFilterView && allTags.length > 0 ? (
              <Form.Select
                size="sm"
                value={selectedTag}
                onChange={(e) => {
                  setSelectedTag(e.target.value);
                  setSelectedStores([]);
                }}
                style={{ width: "180px" }}
                className="daily-sales-header__tag-select"
                disabled={loadingStores}
              >
                <option value="">All Tags</option>
                {allTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </Form.Select>
            ) : null}

            <Form.Select
              size="sm"
              value={selectedStores[0] ?? ""}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedStores(val ? [val] : []);
              }}
              style={{ width: "220px" }}
              className="daily-sales-header__store-select"
              disabled={loadingStores || filteredStores.length === 0}
            >
              <option value="">All Stores</option>
              {filteredStores.map((store) => (
                <option
                  key={`${store.brand_key}:${store.id}`}
                  value={store.store_key}
                >
                  {store.display_name} ({store.store_key})
                </option>
              ))}
            </Form.Select>
          </div>
        </div>
      </div>

      {/* KPI Cards Row */}
      <div className="d-flex justify-content-between align-items-center mb-3">
        <span className="fw-semibold fs-14">Key Metrics</span>
        <ButtonGroup size="sm" className="daily-sales-period-group">
          {KPI_TIME_RANGES.map((range) => (
            <Button
              key={range}
              variant={kpiTimeRange === range ? "primary" : "outline-secondary"}
              onClick={() => setKpiTimeRange(range)}
              className="daily-sales-period-btn"
            >
              {range}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      {/* KPI Cards — live from backend */}
      {kpiError ? (
        <div className="alert alert-danger mb-4" role="alert">
          <i className="ri-error-warning-line me-2"></i>
          Failed to load KPIs: {kpiError}
        </div>
      ) : loadingKpis || !dataRequestsReady ? (
        <Row className="mb-4">
          {[0, 1, 2, 3].map((i) => (
            <Col key={i} xs={6} lg={6} xl={3} className="mb-3 mb-xl-0">
              <Card className="custom-card kpi-card">
                <Card.Body className="p-4" style={{ minHeight: 120 }}>
                  <div className="daily-sales-skeleton daily-sales-skeleton--kpi-label mb-3" />
                  <div className="daily-sales-skeleton daily-sales-skeleton--kpi-value mb-3" />
                  <div className="daily-sales-skeleton daily-sales-skeleton--kpi-sub" />
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      ) : (
        <Row className="mb-4">
          {liveKpis.map((metric, idx) => (
            <Col key={idx} xs={6} lg={6} xl={3} className="mb-3 mb-xl-0">
              <KPICard metric={metric} />
            </Col>
          ))}
        </Row>
      )}

      {/* Main Content Grid */}
      <Row>
        {/* Left Column - Charts & Tables */}
        <Col xl={9}>
          {/* Sales Trend Chart — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {trendError ? (
                <Card className="custom-card">
                  <Card.Body>
                    <div className="alert alert-danger mb-0" role="alert">
                      <i className="ri-error-warning-line me-2"></i>
                      Failed to load trend: {trendError}
                    </div>
                  </Card.Body>
                </Card>
              ) : loadingTrend || !dataRequestsReady ? (
                <Card className="custom-card">
                  <Card.Header className="d-flex justify-content-between align-items-center">
                    <Card.Title className="mb-0">Purchase Activity</Card.Title>
                  </Card.Header>
                  <Card.Body style={{ height: 350 }}>
                    <div className="daily-sales-skeleton daily-sales-skeleton--chart" />
                  </Card.Body>
                </Card>
              ) : (
                <SalesTrendChart
                  data={liveTrend}
                  timeRange={chartTimeRange}
                  onTimeRangeChange={setChartTimeRange}
                />
              )}
            </Col>
          </Row>

          {/* Leaderboards Row — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {leaderboardError ? (
                <div className="alert alert-danger" role="alert">
                  <i className="ri-error-warning-line me-2"></i>
                  Failed to load leaderboard: {leaderboardError}
                </div>
              ) : loadingLeaderboard || !dataRequestsReady ? (
                <Card className="custom-card">
                  <Card.Body style={{ height: 200 }}>
                    <div className="daily-sales-skeleton daily-sales-skeleton--leaderboard-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--leaderboard-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--leaderboard-row" />
                  </Card.Body>
                </Card>
              ) : (
                <Leaderboard
                  topPerformers={liveTopPerformers}
                  bottomPerformers={liveBottomPerformers}
                  timeRange={leaderboardTimeRange}
                  onTimeRangeChange={setLeaderboardTimeRange}
                />
              )}
            </Col>
          </Row>

          {/* Daypart Sales — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {daypartSalesError ? (
                <Card className="custom-card">
                  <Card.Body>
                    <div className="alert alert-danger mb-0" role="alert">
                      <i className="ri-error-warning-line me-2"></i>
                      Failed to load daypart sales: {daypartSalesError}
                    </div>
                  </Card.Body>
                </Card>
              ) : (
                <DaypartSalesCard
                  data={liveDaypartSales}
                  coverage={liveDaypartCoverage}
                  loading={loadingDaypartSales || !dataRequestsReady}
                />
              )}
            </Col>
          </Row>

          {/* Segment Table — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {segmentsError ? (
                <div className="alert alert-danger" role="alert">
                  <i className="ri-error-warning-line me-2"></i>
                  Failed to load segments: {segmentsError}
                </div>
              ) : loadingSegments || !dataRequestsReady ? (
                <Card className="custom-card">
                  <Card.Body style={{ height: 150 }}>
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row" />
                  </Card.Body>
                </Card>
              ) : (
                <SegmentTable
                  data={mooyahCenters?.segments ?? liveSegments}
                  title="Rev Center Breakdown"
                  coverageNote={
                    mooyahCenters?.detailMissing
                      ? `${mooyahCenters.detailMissing} store-days missing a Plum breakdown`
                      : undefined
                  }
                  showComparison={!isDunn && !isMooyah}
                  hierarchy={
                    mooyahCenters?.hierarchy ??
                    (isDunn
                      ? DUNN_REV_CENTER_HIERARCHY
                      : RUSTY_REV_CENTER_HIERARCHY)
                  }
                />
              )}
            </Col>
          </Row>
        </Col>

        {/* Right Sidebar */}
        <Col xl={3}>
          {/* Time Horizon Grid — live from backend */}
          <div className="mb-4">
            {timeHorizonsError ? (
              <Card className="custom-card">
                <Card.Body>
                  <div className="alert alert-danger mb-0" role="alert">
                    <i className="ri-error-warning-line me-2"></i>
                    Failed to load time horizons: {timeHorizonsError}
                  </div>
                </Card.Body>
              </Card>
            ) : loadingTimeHorizons || !dataRequestsReady ? (
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0">
                    Time Horizon Comparison
                  </Card.Title>
                </Card.Header>
                <Card.Body style={{ height: 120 }}>
                  <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                  <div className="daily-sales-skeleton daily-sales-skeleton--table-row" />
                </Card.Body>
              </Card>
            ) : (
              <TimeHorizonGrid data={liveTimeHorizons} />
            )}
          </div>

          {/* Revenue-center chart — live from backend */}
          <div className="mb-4">
            {salesChannelsError ? (
              <Card className="custom-card">
                <Card.Body>
                  <div className="alert alert-danger mb-0" role="alert">
                    <i className="ri-error-warning-line me-2"></i>
                    Failed to load sales channels: {salesChannelsError}
                  </div>
                </Card.Body>
              </Card>
            ) : loadingSalesChannels || !dataRequestsReady ? (
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0">Rev Center Sales Mix</Card.Title>
                </Card.Header>
                <Card.Body style={{ height: 280 }}>
                  <div className="daily-sales-skeleton daily-sales-skeleton--chart-sm" />
                </Card.Body>
              </Card>
            ) : (
              <SalesChannelChart
                data={mooyahCenters?.channels ?? liveSalesChannels}
                title="Rev Center Sales Mix"
                emptyMessage={
                  isMooyah
                    ? "No Plum revenue-center reports for these filters."
                    : undefined
                }
                coverageNote={
                  mooyahCenters?.mixMissing
                    ? `${mooyahCenters.mixMissing} store-days missing a Plum breakdown`
                    : undefined
                }
                hidePercentagesOnMobileUntilTap={!isDunn}
                hierarchy={
                  mooyahCenters?.hierarchy ??
                  (isDunn
                    ? DUNN_REV_CENTER_HIERARCHY
                    : RUSTY_REV_CENTER_HIERARCHY)
                }
              />
            )}
          </div>
        </Col>
      </Row>

      <style jsx global>{`
        .daily-sales-header__selectors {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 0.75rem;
        }

        @media (max-width: 575.98px) {
          .daily-sales-header__selectors {
            width: 100% !important;
          }
        }
      `}</style>
    </div>
  );
}
