import React, { useState, useMemo, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import {
  Card,
  Col,
  Row,
  ButtonGroup,
  Button,
  Form,
  Spinner,
} from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";

import KPICard from "./KPICard";
import TimeHorizonGrid from "./TimeHorizonGrid";
import SegmentTable from "./SegmentTable";
import Leaderboard from "./Leaderboard";
import QuartileTable from "./QuartileTable";
import {
  getRevCenterGroupId,
  getRevCenterColor,
  shouldDisplayRevCenter,
} from "../revCenters";

import type {
  DailyDataPoint,
  KPIMetric,
  TimeHorizonData,
  StorePerformance,
  SalesChannelDatum,
  SegmentRow,
} from "../types";
import { fetchStores, type Store } from "../../../lib/api/stores";
import { getSelectedBrand } from "../../../lib/auth/brandSelection";
import {
  fetchDunnKpis,
  fetchDunnDailyTrend,
  fetchDunnTimeHorizons,
  fetchDunnLeaderboard,
  fetchDunnSalesChannels,
  fetchDunnQuartiles,
  fetchDunnSegments,
} from "../../../lib/api/dunn";
import {
  fetchRustyKpis,
  fetchRustyDailyTrend,
  fetchRustyTimeHorizons,
  fetchRustyLeaderboard,
  fetchRustySalesChannels,
  fetchRustyQuartiles,
  fetchRustySegments,
  downloadDailyFlashPdf,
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

/** Convert a Date to UTC YYYY-MM-DD */
function toYMDUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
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

export default function DailySalesDashboard() {
  const [selectedDate, setSelectedDate] = useState<Date>(defaultAsOfDate);
  const [kpiTimeRange, setKpiTimeRange] = useState("1D");
  const [chartTimeRange, setChartTimeRange] = useState("1W");
  const [leaderboardTimeRange, setLeaderboardTimeRange] = useState("1W");

  // Brand/store filtering state
  const [selectedBrandFilter, setSelectedBrandFilter] = useState<
    "rusty_taco" | "dunn_brothers"
  >("rusty_taco");

  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [loadingStores, setLoadingStores] = useState(true);

  const [accessibleBrands, setAccessibleBrands] = useState<string[]>([]);
  const [loadingBrands, setLoadingBrands] = useState(true);

  // ── Live data state (KPIs + Purchase Activity) ──────────────────────────
  const [liveKpis, setLiveKpis] = useState<KPIMetric[]>([]);
  const [loadingKpis, setLoadingKpis] = useState(false);
  const [kpiError, setKpiError] = useState<string | null>(null);

  const [liveTrend, setLiveTrend] = useState<DailyDataPoint[]>([]);
  const [loadingTrend, setLoadingTrend] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);

  // ── Live data state (remaining widgets) ─────────────────────────────────
  const [liveTimeHorizons, setLiveTimeHorizons] = useState<TimeHorizonData[]>(
    [],
  );
  const [loadingTimeHorizons, setLoadingTimeHorizons] = useState(false);
  const [timeHorizonsError, setTimeHorizonsError] = useState<string | null>(
    null,
  );

  const [liveTopPerformers, setLiveTopPerformers] = useState<
    StorePerformance[]
  >([]);
  const [liveBottomPerformers, setLiveBottomPerformers] = useState<
    StorePerformance[]
  >([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);

  const [liveSalesChannels, setLiveSalesChannels] = useState<
    SalesChannelDatum[]
  >([]);
  const [loadingSalesChannels, setLoadingSalesChannels] = useState(false);
  const [salesChannelsError, setSalesChannelsError] = useState<string | null>(
    null,
  );

  const [liveQuartiles, setLiveQuartiles] = useState<
    { quartile: string; auv: number; delta: number }[]
  >([]);
  const [loadingQuartiles, setLoadingQuartiles] = useState(false);
  const [quartilesError, setQuartilesError] = useState<string | null>(null);

  const [liveSegments, setLiveSegments] = useState<SegmentRow[]>([]);
  const [loadingSegments, setLoadingSegments] = useState(false);
  const [segmentsError, setSegmentsError] = useState<string | null>(null);

  // PDF download state
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const mobileDateInputRef = useRef<HTMLInputElement | null>(null);

  // Derive storeIds for the API queries.
  // When a specific store is selected -> filter to just that store.
  // When "All Stores" is selected -> omit storeIds so backend auth scope is used.
  const selectedStoreIds: number[] | undefined = useMemo(() => {
    if (selectedStores.length > 0) {
      // User picked a specific store from the dropdown
      const ids = selectedStores
        .map((key) => parseInt(key, 10))
        .filter((n) => !isNaN(n) && n > 0);
      return ids.length > 0 ? ids : undefined;
    }

    // "All Stores"
    return undefined;
  }, [selectedStores]);

  const asOf = useMemo(() => toYMDUtc(selectedDate), [selectedDate]);
  const isDunn = selectedBrandFilter === "dunn_brothers";

  // ── Load accessible brands ──────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        setLoadingBrands(true);
        const res = await fetch(withBase("/api/auth/brands"), {
          credentials: "include",
        });
        if (!res.ok)
          throw new Error(`Failed to fetch brands: ${res.statusText}`);
        const data = await res.json();
        const brands = Array.isArray(data?.brands) ? data.brands : [];
        setAccessibleBrands(brands);

        if (brands.length > 0) {
          const preferred = brands.includes("rusty_taco")
            ? "rusty_taco"
            : brands[0];
          setSelectedBrandFilter((prev) =>
            brands.includes(prev) ? prev : (preferred as any),
          );
        }
      } catch (err) {
        console.error("Failed to load accessible brands:", err);
        setAccessibleBrands([]);
      } finally {
        setLoadingBrands(false);
      }
    })();
  }, []);

  // ── Load stores whenever brand selection changes ────────────────────────
  useEffect(() => {
    const selectedBrand = getSelectedBrand();
    if (!selectedBrand) return;

    const effectiveBrandKeys = [selectedBrandFilter].filter((b) =>
      accessibleBrands.includes(b),
    );

    if (effectiveBrandKeys.length === 0) {
      setStores([]);
      setSelectedStores([]);
      setLoadingStores(false);
      return;
    }

    (async () => {
      try {
        setLoadingStores(true);
        const storesList = await fetchStores(effectiveBrandKeys);
        setStores(storesList);
        setSelectedStores([]);
      } catch (err) {
        console.error("Failed to load stores:", err);
      } finally {
        setLoadingStores(false);
      }
    })();
  }, [selectedBrandFilter, accessibleBrands]);

  // ── Fetch KPIs from backend ─────────────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingKpis(true);
        setKpiError(null);
        const resp = isDunn
          ? await fetchDunnKpis({
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyKpis({
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) setLiveKpis(resp.kpis);
      } catch (err: any) {
        console.error("[KPI fetch]", err);
        if (!cancelled) setKpiError(err.message ?? "Failed to load KPIs");
      } finally {
        if (!cancelled) setLoadingKpis(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, kpiTimeRange, selectedStoreIds, loadingStores, isDunn]);

  // ── Fetch daily trend from backend ──────────────────────────────────────
  useEffect(() => {
    // Wait until we know the user's accessible stores before querying
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingTrend(true);
        setTrendError(null);
        const resp = isDunn
          ? await fetchDunnDailyTrend({
              asOf,
              range: chartTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyDailyTrend({
              asOf,
              range: chartTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) setLiveTrend(resp.dailyTrend);
      } catch (err: any) {
        console.error("[Trend fetch]", err);
        if (!cancelled) setTrendError(err.message ?? "Failed to load trend");
      } finally {
        if (!cancelled) setLoadingTrend(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, chartTimeRange, selectedStoreIds, loadingStores, isDunn]);

  const formattedDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const maxSelectableDateYmd = toYMDUtc(defaultAsOfDate());

  const handleDateInput = (value: string) => {
    if (!value) return;
    const [y, m, d] = value.split("-").map(Number);
    const next = new Date(y, m - 1, d);
    const max = defaultAsOfDate();
    setSelectedDate(next > max ? max : next);
  };

  // ── Fetch time horizons (PTD/QTD/YTD) from backend ─────────────────────
  useEffect(() => {
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingTimeHorizons(true);
        setTimeHorizonsError(null);
        const resp = isDunn
          ? await fetchDunnTimeHorizons({
              asOf,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyTimeHorizons({
              asOf,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) setLiveTimeHorizons(resp.timeHorizons);
      } catch (err: any) {
        console.error("[TimeHorizons fetch]", err);
        if (!cancelled)
          setTimeHorizonsError(err.message ?? "Failed to load time horizons");
      } finally {
        if (!cancelled) setLoadingTimeHorizons(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, selectedStoreIds, loadingStores, isDunn]);

  // ── Fetch leaderboard from backend ──────────────────────────────────────
  useEffect(() => {
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingLeaderboard(true);
        setLeaderboardError(null);
        const resp = isDunn
          ? await fetchDunnLeaderboard({
              asOf,
              range: leaderboardTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustyLeaderboard({
              asOf,
              range: leaderboardTimeRange,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveTopPerformers(resp.topPerformers);
          setLiveBottomPerformers(resp.bottomPerformers);
        }
      } catch (err: any) {
        console.error("[Leaderboard fetch]", err);
        if (!cancelled)
          setLeaderboardError(err.message ?? "Failed to load leaderboard");
      } finally {
        if (!cancelled) setLoadingLeaderboard(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, leaderboardTimeRange, selectedStoreIds, loadingStores, isDunn]);

  // ── Fetch sales channels from backend ───────────────────────────────────
  useEffect(() => {
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingSalesChannels(true);
        setSalesChannelsError(null);
        const resp = isDunn
          ? await fetchDunnSalesChannels({
              asOf,
              storeIds: selectedStoreIds,
            })
          : await fetchRustySalesChannels({
              asOf,
              storeIds: selectedStoreIds,
            });
        if (!cancelled) {
          setLiveSalesChannels(
            isDunn
              ? resp.salesChannels.map((d) => ({
                  ...d,
                  color: getRevCenterColor(d.revCenterId),
                }))
              : aggregateRustySalesChannels(resp.salesChannels),
          );
        }
      } catch (err: any) {
        console.error("[SalesChannels fetch]", err);
        if (!cancelled)
          setSalesChannelsError(err.message ?? "Failed to load sales channels");
      } finally {
        if (!cancelled) setLoadingSalesChannels(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, selectedStoreIds, loadingStores, isDunn]);

  // ── Fetch quartiles from backend ────────────────────────────────────────
  useEffect(() => {
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingQuartiles(true);
        setQuartilesError(null);
        const resp = isDunn
          ? await fetchDunnQuartiles({
              asOf,
              range: leaderboardTimeRange, // same range as leaderboard
              storeIds: selectedStoreIds,
            })
          : await fetchRustyQuartiles({
              asOf,
              range: leaderboardTimeRange, // same range as leaderboard
              storeIds: selectedStoreIds,
            });
        if (!cancelled) setLiveQuartiles(resp.quartiles);
      } catch (err: any) {
        console.error("[Quartiles fetch]", err);
        if (!cancelled)
          setQuartilesError(err.message ?? "Failed to load quartiles");
      } finally {
        if (!cancelled) setLoadingQuartiles(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, leaderboardTimeRange, selectedStoreIds, loadingStores, isDunn]);

  // ── Fetch segments from backend ─────────────────────────────────────────
  useEffect(() => {
    if (loadingStores) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingSegments(true);
        setSegmentsError(null);
        const resp = isDunn
          ? await fetchDunnSegments({
              asOf,
              range: kpiTimeRange,
              storeIds: selectedStoreIds,
            })
          : await fetchRustySegments({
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
        console.error("[Segments fetch]", err);
        if (!cancelled)
          setSegmentsError(err.message ?? "Failed to load segments");
      } finally {
        if (!cancelled) setLoadingSegments(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, kpiTimeRange, selectedStoreIds, loadingStores, isDunn]);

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
            <Form.Control
              type="date"
              size="sm"
              value={toYMDUtc(selectedDate)}
              max={maxSelectableDateYmd}
              onChange={(e) => handleDateInput(e.target.value)}
              style={{ width: "150px" }}
              className="daily-sales-header__date-input border-opacity-50"
            />
            <button
              type="button"
              className="daily-sales-header__date-icon-btn"
              aria-label="Select date"
              onClick={() => {
                const input = mobileDateInputRef.current;
                if (!input) return;
                const withPicker = input as HTMLInputElement & {
                  showPicker?: () => void;
                };
                if (typeof withPicker.showPicker === "function") {
                  withPicker.showPicker();
                  return;
                }
                input.click();
              }}
            >
              <i className="ri-calendar-line" />
            </button>
            <Form.Control
              type="date"
              ref={mobileDateInputRef}
              value={toYMDUtc(selectedDate)}
              max={maxSelectableDateYmd}
              onChange={(e) => handleDateInput(e.target.value)}
              className="daily-sales-header__date-input-mobile"
              aria-hidden="true"
              tabIndex={-1}
            />
          </div>
        </div>

        <div className="daily-sales-header__controls d-flex align-items-center gap-3 flex-wrap">
          <div className="daily-sales-header__selectors">
            {/* Restaurant (Brand) Dropdown - show only if user has >1 accessible brand */}
            {loadingBrands ? null : accessibleBrands.length > 1 ? (
              <Form.Select
                size="sm"
                value={selectedBrandFilter}
                onChange={(e) =>
                  setSelectedBrandFilter(
                    e.target.value as "rusty_taco" | "dunn_brothers",
                  )
                }
                style={{ width: "200px" }}
                className="daily-sales-header__brand-select"
              >
                {accessibleBrands.includes("rusty_taco") && (
                  <option value="rusty_taco">Rusty Taco</option>
                )}
                {accessibleBrands.includes("dunn_brothers") && (
                  <option value="dunn_brothers">Dunn Brothers</option>
                )}
              </Form.Select>
            ) : null}

            {/* Store Dropdown */}
            <Form.Select
              size="sm"
              value={selectedStores.length === 1 ? selectedStores[0] : ""}
              onChange={(e) => {
                const value = e.target.value;
                if (value === "") {
                  setSelectedStores([]);
                } else {
                  setSelectedStores([value]);
                }
              }}
              style={{ width: "280px" }}
              className="daily-sales-header__store-select"
              disabled={loadingStores || stores.length === 0}
            >
              <option value="">
                {loadingStores ? "Loading..." : "All Stores"}
              </option>
              {stores.map((store) => (
                <option
                  key={`${store.brand_key}:${store.id}`}
                  value={store.store_key}
                >
                  {store.display_name} ({store.store_key})
                </option>
              ))}
            </Form.Select>
          </div>

          {/* Download Daily Flash PDF */}
          {!isDunn ? (
            <Button
              size="sm"
              variant="outline-primary"
              className="daily-sales-header__pdf-btn"
              disabled={downloadingPdf}
              onClick={async () => {
                try {
                  setDownloadingPdf(true);
                  await downloadDailyFlashPdf({
                    asOf,
                    storeIds: selectedStoreIds,
                  });
                } catch (err: any) {
                  console.error("[PDF download]", err);
                  alert(
                    "Failed to generate PDF: " +
                      (err.message ?? "Unknown error"),
                  );
                } finally {
                  setDownloadingPdf(false);
                }
              }}
            >
              {downloadingPdf ? (
                <>
                  <Spinner animation="border" size="sm" className="me-1" />
                  Generating…
                </>
              ) : (
                <>
                  <i className="ri-file-pdf-2-line me-1"></i>
                  Daily Flash
                </>
              )}
            </Button>
          ) : null}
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
      ) : loadingKpis ? (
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
              ) : loadingTrend ? (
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
              ) : loadingLeaderboard ? (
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

          {/* Segment Table — live from backend */}
          <Row className="mb-4">
            <Col xs={12}>
              {segmentsError ? (
                <div className="alert alert-danger" role="alert">
                  <i className="ri-error-warning-line me-2"></i>
                  Failed to load segments: {segmentsError}
                </div>
              ) : loadingSegments ? (
                <Card className="custom-card">
                  <Card.Body style={{ height: 150 }}>
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                    <div className="daily-sales-skeleton daily-sales-skeleton--table-row" />
                  </Card.Body>
                </Card>
              ) : (
                <SegmentTable
                  data={liveSegments}
                  title={isDunn ? "Segment Breakdown" : "Rev Center Breakdown"}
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
            ) : loadingTimeHorizons ? (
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

          {/* Sales Channel Chart — live from backend */}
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
            ) : loadingSalesChannels ? (
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0">Sales Channel</Card.Title>
                </Card.Header>
                <Card.Body style={{ height: 280 }}>
                  <div className="daily-sales-skeleton daily-sales-skeleton--chart-sm" />
                </Card.Body>
              </Card>
            ) : (
              <SalesChannelChart
                data={liveSalesChannels}
                title={isDunn ? "Sales Channel" : "Rev Center Sales Mix"}
                hidePercentagesOnMobileUntilTap={!isDunn}
              />
            )}
          </div>

          {/* Quartile Table — live from backend */}
          <div className="mb-4">
            {quartilesError ? (
              <Card className="custom-card">
                <Card.Body>
                  <div className="alert alert-danger mb-0" role="alert">
                    <i className="ri-error-warning-line me-2"></i>
                    Failed to load quartiles: {quartilesError}
                  </div>
                </Card.Body>
              </Card>
            ) : loadingQuartiles ? (
              <Card className="custom-card">
                <Card.Header>
                  <Card.Title className="mb-0">AUV by Quartile</Card.Title>
                </Card.Header>
                <Card.Body style={{ height: 120 }}>
                  <div className="daily-sales-skeleton daily-sales-skeleton--table-row mb-2" />
                  <div className="daily-sales-skeleton daily-sales-skeleton--table-row" />
                </Card.Body>
              </Card>
            ) : (
              <QuartileTable data={liveQuartiles} />
            )}
          </div>
        </Col>
      </Row>
    </div>
  );
}
