import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";
import { useAuthenticatedUser } from "@/src/lib/auth/AuthenticatedUserContext";

import type {
  HotColdAggregate,
  HotColdItem,
  HotColdMeasure,
  HotColdStore,
  HotColdStoreOption,
} from "../api/types";
import { useDunnHotColdAnalysis } from "../hooks/useDunnHotColdAnalysis";
import {
  classifiedShare,
  classifiedTotal,
  displayClassifiedTotal,
  formatMeasure,
  formatWeekRange,
  hasClassifiedActivity,
  mergeStoreOptions,
  metricValue,
  percentagePointDelta,
  splitKind,
  sortStores,
  weeklyTrendWindow,
  type StoreSort,
  unclassifiedQuantityShare,
} from "../utils/metrics";
import { canManageDunnHotColdData } from "../utils/access";
import styles from "./DunnHotColdDashboard.module.css";
import { DataStatusModal } from "./DataStatusModal";
import { UnclassifiedItemsTable } from "./UnclassifiedItemsTable";

const EMPTY: HotColdAggregate = {
  hot: { quantity: 0, netSales: 0 },
  cold: { quantity: 0, netSales: 0 },
  unclassified: { quantity: 0, netSales: 0 },
  classifiedLineCount: 0,
  unclassifiedLineCount: 0,
  mappingCoveragePercent: 0,
};

type ItemFilter = "all" | "both" | "hot" | "cold";
type TimeView = "week" | "period";

function percent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function measureNoun(measure: HotColdMeasure): string {
  return measure === "quantity" ? "quantity" : "net sales";
}

function formatSourceDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value.slice(0, 10)}T00:00:00Z`));
}

function SplitBar({
  aggregate,
  measure,
  labels = true,
  benchmark,
}: {
  aggregate: HotColdAggregate;
  measure: HotColdMeasure;
  labels?: boolean;
  benchmark?: number;
}) {
  const hot = classifiedShare(aggregate, "hot", measure);
  const cold = classifiedShare(aggregate, "cold", measure);
  const hasData = displayClassifiedTotal(aggregate, measure) > 0;
  return (
    <div
      className={`${styles.splitBar} ${hasData ? "" : styles.splitBarEmpty}`}
      aria-label={
        hasData
          ? `${percent(hot)} hot, ${percent(cold)} cold`
          : "No classified drinks"
      }
    >
      {hasData ? (
        <>
          <span className={styles.hotFill} style={{ width: `${hot}%` }} />
          <span className={styles.coldFill} style={{ width: `${cold}%` }} />
          {labels && hot > 0 ? (
            <span className={styles.hotBarLabel}>{percent(hot)}</span>
          ) : null}
          {labels && cold > 0 ? (
            <span className={styles.coldBarLabel}>{percent(cold)}</span>
          ) : null}
          {typeof benchmark === "number" ? (
            <i
              className={styles.benchmark}
              style={{
                left: `${Math.min(100, Math.max(0, 100 - benchmark))}%`,
              }}
              aria-hidden="true"
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function MixLegend({ benchmark }: { benchmark?: number }) {
  return (
    <div className={styles.mixLegend} aria-label="Chart legend">
      <span>
        <i className={styles.hotDot} aria-hidden="true" />
        Red = Hot
      </span>
      <span>
        <i className={styles.coldDot} aria-hidden="true" />
        Blue = Cold
      </span>
      {typeof benchmark === "number" ? (
        <span>
          <i className={styles.benchmarkKey} aria-hidden="true" />
          White line = combined store mix ({percent(100 - benchmark)} hot /{" "}
          {percent(benchmark)} cold)
        </span>
      ) : null}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div
      className={styles.skeleton}
      role="status"
      aria-label="Loading hot and cold analysis"
    >
      <div className={styles.skeletonHero} />
      <div className={styles.skeletonSide} />
      <div className={styles.skeletonChart}>
        {Array.from({ length: 9 }, (_, index) => (
          <span
            key={index}
            style={{ height: `${46 + ((index * 11) % 38)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function EmptyCard({ message }: { message: string }) {
  return (
    <div className={styles.emptyCard}>
      <i className="ri-cup-line" aria-hidden="true" />
      <strong>No drink data</strong>
      <span>{message}</span>
    </div>
  );
}

function ItemBreakdown({
  items,
  measure,
}: {
  items: HotColdItem[];
  measure: HotColdMeasure;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"total" | "cold" | "name">("total");
  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const filtered = items.filter((item) => {
      const kind = splitKind(item);
      const matchesTemperature = filter === "all" || kind === filter;
      const matchesSearch =
        query.length === 0 ||
        item.itemName.toLocaleLowerCase().includes(query) ||
        item.itemId.toLocaleLowerCase().includes(query);
      return matchesTemperature && matchesSearch;
    });
    return [...filtered].sort((left, right) => {
      if (sort === "name") return left.itemName.localeCompare(right.itemName);
      if (sort === "cold") {
        return (
          classifiedShare(right, "cold", measure) -
          classifiedShare(left, "cold", measure)
        );
      }
      return classifiedTotal(right, measure) - classifiedTotal(left, measure);
    });
  }, [filter, items, measure, search, sort]);
  const bothCount = items.filter((item) => splitKind(item) === "both").length;

  return (
    <section className={styles.breakdownCard}>
      <button
        className={styles.breakdownHeader}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <i
          className={open ? "ri-arrow-down-s-line" : "ri-arrow-right-s-line"}
          aria-hidden="true"
        />
        <span>
          <strong>By POS item</strong>
          <small>
            {items.length} exact POS items · {bothCount} served both hot and
            cold
          </small>
        </span>
        <b>{open ? "Hide" : "Show breakdown"}</b>
      </button>
      {open ? (
        <div className={styles.breakdownBody}>
          <div className={styles.breakdownControls}>
            <div className={styles.pills} aria-label="Filter POS items">
              {(["all", "both", "hot", "cold"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {value === "all"
                    ? "All"
                    : value === "both"
                      ? "Served both ways"
                      : value === "hot"
                        ? "Hot only"
                        : "Cold only"}
                </button>
              ))}
            </div>
            <div className={styles.itemTableActions}>
              <label className={styles.itemSearch}>
                <i className="ri-search-line" aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search items or IDs"
                  aria-label="Search POS items by name or item ID"
                />
              </label>
              <label>
                <span>Sort by</span>
                <select
                  value={sort}
                  onChange={(event) =>
                    setSort(event.target.value as typeof sort)
                  }
                >
                  <option value="total">
                    {measure === "quantity" ? "Quantity" : "Net sales"}
                  </option>
                  <option value="cold">Cold share</option>
                  <option value="name">Item name</option>
                </select>
              </label>
            </div>
          </div>
          <MixLegend />
          {rows.length ? (
            <div className={styles.breakdownTable}>
              <div className={styles.itemTableHeader} aria-hidden="true">
                <span>POS item</span>
                <span className={styles.centeredMetric}>
                  {measure === "quantity" ? "Quantity" : "Net sales"}
                </span>
                <span>Hot vs. cold</span>
                <span className={styles.centeredMetric}>Hot</span>
                <span className={styles.centeredMetric}>Cold</span>
              </div>
              {rows.map((item) => {
                const kind = splitKind(item);
                return (
                  <div
                    className={styles.itemRow}
                    key={`${item.itemId}:${item.itemName}`}
                  >
                    <strong>
                      {item.itemName}
                      {kind !== "both" && kind !== "empty" ? (
                        <small>
                          {kind === "hot" ? "Hot only" : "Cold only"}
                        </small>
                      ) : null}
                    </strong>
                    <span className={styles.centeredMetric}>
                      {formatMeasure(classifiedTotal(item, measure), measure)}
                    </span>
                    <SplitBar aggregate={item} measure={measure} labels />
                    <span className={styles.centeredMetric}>
                      {formatMeasure(metricValue(item.hot, measure), measure)}
                    </span>
                    <span className={styles.centeredMetric}>
                      {formatMeasure(metricValue(item.cold, measure), measure)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyCard
              message={
                search.trim()
                  ? `No items match “${search.trim()}”.`
                  : "No items match this filter."
              }
            />
          )}
        </div>
      ) : null}
    </section>
  );
}

function StoreBreakdown({
  stores,
  measure,
}: {
  stores: HotColdStore[];
  measure: HotColdMeasure;
}) {
  const [open, setOpen] = useState(false);
  const [sort, setSort] = useState<StoreSort>("cold");
  const overall: HotColdAggregate = stores.reduce(
    (sum, store) => ({
      hot: {
        quantity: sum.hot.quantity + store.hot.quantity,
        netSales: sum.hot.netSales + store.hot.netSales,
      },
      cold: {
        quantity: sum.cold.quantity + store.cold.quantity,
        netSales: sum.cold.netSales + store.cold.netSales,
      },
      unclassified: {
        quantity: sum.unclassified.quantity + store.unclassified.quantity,
        netSales: sum.unclassified.netSales + store.unclassified.netSales,
      },
      classifiedLineCount: sum.classifiedLineCount + store.classifiedLineCount,
      unclassifiedLineCount:
        sum.unclassifiedLineCount + store.unclassifiedLineCount,
      mappingCoveragePercent: 0,
    }),
    EMPTY,
  );
  const benchmark = classifiedShare(overall, "cold", measure);
  const rows = useMemo(
    () => sortStores(stores, sort, measure),
    [measure, sort, stores],
  );
  const min = rows.reduce<HotColdStore | null>(
    (result, store) =>
      !result ||
      classifiedShare(store, "cold", measure) <
        classifiedShare(result, "cold", measure)
        ? store
        : result,
    null,
  );
  const max = rows.reduce<HotColdStore | null>(
    (result, store) =>
      !result ||
      classifiedShare(store, "cold", measure) >
        classifiedShare(result, "cold", measure)
        ? store
        : result,
    null,
  );

  return (
    <section className={styles.breakdownCard}>
      <button
        className={styles.breakdownHeader}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <i
          className={open ? "ri-arrow-down-s-line" : "ri-arrow-right-s-line"}
          aria-hidden="true"
        />
        <span>
          <strong>By store</strong>
          <small>
            {stores.length} stores
            {min && max
              ? ` · cold share ranges from ${percent(classifiedShare(min, "cold", measure))} (${min.storeName}) to ${percent(classifiedShare(max, "cold", measure))} (${max.storeName})`
              : ""}
          </small>
        </span>
        <b>{open ? "Hide" : "Show breakdown"}</b>
      </button>
      {open ? (
        <div className={styles.breakdownBody}>
          <div
            className={`${styles.breakdownControls} ${styles.storeControls}`}
          >
            <MixLegend benchmark={benchmark} />
            <label>
              <span>Sort by</span>
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as typeof sort)}
              >
                <option value="cold">Highest cold %</option>
                <option value="hot">Highest hot %</option>
                <option value="total">
                  {measure === "quantity" ? "Quantity" : "Net sales"}
                </option>
                <option value="name">Store name</option>
              </select>
            </label>
          </div>
          <p className={styles.benchmarkNote}>
            The white line uses the combined {measureNoun(measure)} for the
            stores shown in this selection, so larger stores carry more weight.
            “Vs. all stores” compares cold share in percentage points.
          </p>
          {rows.length ? (
            <div className={styles.breakdownTable}>
              <div className={styles.storeTableHeader} aria-hidden="true">
                <span>Store</span>
                <span className={styles.centeredMetric}>
                  {measure === "quantity" ? "Quantity" : "Net sales"}
                </span>
                <span>Hot vs. cold</span>
                <span className={styles.centeredMetric}>Cold</span>
                <span>Vs. all stores</span>
              </div>
              {rows.map((store) => {
                const cold = classifiedShare(store, "cold", measure);
                const delta = cold - benchmark;
                return (
                  <div className={styles.storeRow} key={store.storeId}>
                    <strong>
                      {store.storeName}
                      <small>#{store.storeId}</small>
                    </strong>
                    <span className={styles.centeredMetric}>
                      {formatMeasure(classifiedTotal(store, measure), measure)}
                    </span>
                    <SplitBar
                      aggregate={store}
                      measure={measure}
                      labels
                      benchmark={benchmark}
                    />
                    <b className={styles.centeredMetric}>{percent(cold)}</b>
                    <em
                      className={delta >= 0 ? styles.positive : styles.negative}
                    >
                      {delta >= 0 ? "+" : ""}
                      {delta.toFixed(1)} pp
                    </em>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyCard message="No store breakdown is available for this selection." />
          )}
        </div>
      ) : null}
    </section>
  );
}

export function DunnHotColdDashboard() {
  const user = useAuthenticatedUser();
  const capabilities = user?.capabilities ?? [];
  const canManageData = canManageDunnHotColdData(user?.role, capabilities);
  const [measure, setMeasure] = useState<HotColdMeasure>("quantity");
  const [timeView, setTimeView] = useState<TimeView>("week");
  const [requestedWeek, setRequestedWeek] = useState<string | null>(null);
  const [requestedPeriod, setRequestedPeriod] = useState<string | null>(null);
  const [storeId, setStoreId] = useState("ALL");
  const [storeOptions, setStoreOptions] = useState<HotColdStoreOption[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const { data, loading, error, retry } = useDunnHotColdAnalysis({
    view: timeView,
    weekStart: timeView === "week" ? requestedWeek : null,
    periodStart: timeView === "period" ? requestedPeriod : null,
    storeId,
  });
  const selected =
    timeView === "period" ? data?.selectedPeriod : data?.selectedWeek;

  useEffect(() => {
    if (!data?.stores.length) return;
    setStoreOptions((current) => mergeStoreOptions(current, data.stores));
  }, [data?.stores]);

  const availableWeeks = useMemo(
    () =>
      [...(data?.availableWeeks ?? [])].sort((left, right) =>
        left.weekStart.localeCompare(right.weekStart),
      ),
    [data?.availableWeeks],
  );
  const selectedIndex = availableWeeks.findIndex(
    (week) => week.weekStart === data?.selectedWeek?.weekStart,
  );
  const availablePeriods = useMemo(
    () =>
      [...(data?.availablePeriods ?? [])].sort((left, right) =>
        left.startDate.localeCompare(right.startDate),
      ),
    [data?.availablePeriods],
  );
  const selectedPeriodIndex = availablePeriods.findIndex(
    (period) => period.periodKey === data?.selectedPeriod?.periodKey,
  );
  const prior =
    timeView === "period"
      ? (data?.priorPeriod ?? null)
      : (data?.priorWeek ?? null);
  const delta = selected
    ? percentagePointDelta(selected, prior, measure)
    : null;
  const selectedRange = data
    ? timeView === "period" && data.selectedPeriod
      ? {
          start: data.selectedPeriod.dataStartDate,
          end: data.selectedPeriod.dataThrough,
        }
      : data.selectedWeek
        ? {
            start: data.selectedWeek.weekStart,
            end: data.selectedWeek.dataThrough,
          }
        : null
    : null;
  const selectionLabel =
    timeView === "period" && data?.selectedPeriod
      ? `P${data.selectedPeriod.periodNumber}`
      : data?.selectedWeek?.isPartial
        ? "Week to date"
        : "Week";
  const selectedFiscalYear =
    data?.selectedPeriod?.fiscalYear ??
    data?.periods[0]?.fiscalYear ??
    (data?.selectedWeek
      ? new Date(`${data.selectedWeek.weekStart}T00:00:00Z`).getUTCFullYear()
      : null);
  const weeklyTrend = useMemo(
    () =>
      data?.selectedWeek
        ? weeklyTrendWindow(data.weeklyTrend, data.selectedWeek.weekStart)
        : [],
    [data?.weeklyTrend, data?.selectedWeek],
  );
  const trend =
    timeView === "week"
      ? weeklyTrend.map((week) => ({
          key: week.weekStart,
          label: `${formatSourceDate(week.weekStart).replace(/, \d{4}$/, "")}${week.isPartial ? " · WTD" : ""}`,
          description: `${formatWeekRange(week.weekStart, week.dataThrough)}${week.isPartial ? " · week to date" : ""}`,
          aggregate: week,
        }))
      : (data?.periods ?? []).map((period) => ({
          key: period.periodKey,
          label: period.label,
          description: `${period.label} · ${formatWeekRange(period.dataStartDate, period.dataThrough)}`,
          aggregate: period,
        }));
  const selectedStoreName =
    storeId === "ALL"
      ? "All stores"
      : (storeOptions.find((store) => store.storeId === storeId)?.storeName ??
        `Store #${storeId}`);

  return (
    <Fragment>
      <Seo title="Dunn Hot / Cold Analysis" />
      <main className={styles.page} aria-busy={loading}>
        <header className={styles.header}>
          <div className={styles.titleBlock}>
            <nav aria-label="Breadcrumb">
              <Link href="/app/analytics">Dunn Brothers</Link>
              <span>/</span>
              <span>Analytics</span>
            </nav>
            <h1>Hot / Cold Analysis</h1>
          </div>
          <div className={styles.toolbar}>
            <fieldset className={styles.measureToggle}>
              <legend>Measure by</legend>
              <button
                type="button"
                aria-pressed={measure === "quantity"}
                onClick={() => setMeasure("quantity")}
              >
                Quantity
              </button>
              <button
                type="button"
                aria-pressed={measure === "netSales"}
                title="Parent item plus charged-modifier net sales"
                onClick={() => setMeasure("netSales")}
              >
                Net
                <br />
                sales
              </button>
            </fieldset>
            <fieldset className={styles.timeToggle}>
              <legend>View by</legend>
              <button
                type="button"
                aria-pressed={timeView === "week"}
                onClick={() => setTimeView("week")}
              >
                Week
              </button>
              <button
                type="button"
                aria-pressed={timeView === "period"}
                onClick={() => setTimeView("period")}
              >
                Period
              </button>
            </fieldset>
            <div className={styles.weekControl}>
              <button
                type="button"
                aria-label={`Previous ${timeView}`}
                disabled={
                  (timeView === "week"
                    ? selectedIndex <= 0
                    : selectedPeriodIndex <= 0) || loading
                }
                onClick={() => {
                  if (timeView === "period") {
                    setRequestedPeriod(
                      availablePeriods[selectedPeriodIndex - 1]?.startDate ??
                        null,
                    );
                  } else {
                    setRequestedWeek(
                      availableWeeks[selectedIndex - 1]?.weekStart ?? null,
                    );
                  }
                }}
              >
                <i className="ri-arrow-left-s-line" />
              </button>
              <div>
                <strong>
                  {timeView === "period" && data?.selectedPeriod
                    ? `P${data.selectedPeriod.periodNumber} · ${formatWeekRange(data.selectedPeriod.startDate, data.selectedPeriod.endDate)}`
                    : data?.selectedWeek
                      ? `Week of ${formatWeekRange(data.selectedWeek.weekStart, data.selectedWeek.weekEnd)}`
                      : "Latest available week"}
                </strong>
                {timeView === "period" && data?.selectedPeriod ? (
                  <small>
                    FY{data.selectedPeriod.fiscalYear}
                    {" · "}
                    {data.selectedPeriod.isComplete
                      ? "Complete"
                      : `Through ${formatSourceDate(data.selectedPeriod.dataThrough)}`}
                  </small>
                ) : data?.selectedWeek ? (
                  <small>
                    {data.selectedWeek.isPartial
                      ? `WTD · through ${formatSourceDate(data.selectedWeek.dataThrough)}`
                      : [
                          data.selectedWeek.periodLabel,
                          data.selectedWeek.weekNumber
                            ? `Week ${data.selectedWeek.weekNumber}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </small>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={`Next ${timeView}`}
                disabled={
                  (timeView === "week"
                    ? selectedIndex < 0 ||
                      selectedIndex >= availableWeeks.length - 1
                    : selectedPeriodIndex < 0 ||
                      selectedPeriodIndex >= availablePeriods.length - 1) ||
                  loading
                }
                onClick={() => {
                  if (timeView === "period") {
                    setRequestedPeriod(
                      availablePeriods[selectedPeriodIndex + 1]?.startDate ??
                        null,
                    );
                  } else {
                    setRequestedWeek(
                      availableWeeks[selectedIndex + 1]?.weekStart ?? null,
                    );
                  }
                }}
              >
                <i className="ri-arrow-right-s-line" />
              </button>
            </div>
            <label className={styles.storeSelect}>
              <span>Store</span>
              <select
                value={storeId}
                onChange={(event) => setStoreId(event.target.value)}
              >
                <option value="ALL">All stores ({storeOptions.length})</option>
                {storeOptions.map((store) => (
                  <option value={store.storeId} key={store.storeId}>
                    {store.storeName}
                  </option>
                ))}
              </select>
            </label>
            {canManageData ? (
              <button
                className={styles.dataStatusButton}
                type="button"
                onClick={() => setStatusOpen(true)}
              >
                <i className="ri-database-2-line" aria-hidden="true" />
                Data status
              </button>
            ) : null}
          </div>
        </header>

        {error && !data ? (
          <div className={styles.errorCard} role="alert">
            <i className="ri-error-warning-line" />
            <div>
              <strong>Couldn’t load hot / cold analysis</strong>
              <span>{error}</span>
            </div>
            <button type="button" onClick={retry}>
              Try again
            </button>
          </div>
        ) : null}
        {loading && !data ? <DashboardSkeleton /> : null}
        {loading && data ? <p role="status">Updating report…</p> : null}
        {data?.accessCoverage?.partialWeeksWithheld && (
          <div className={styles.inlineError} role="status">
            Weeks outside your ownership period are unavailable. Select a
            complete week within your permitted dates.
          </div>
        )}

        {data && selected ? (
          <>
            {error ? (
              <div className={styles.inlineError} role="alert">
                Refresh failed. Showing the last loaded data.{" "}
                <button onClick={retry}>Retry</button>
              </div>
            ) : null}
            <p className={styles.freshnessNote}>
              Refreshed daily · Data through{" "}
              {data.sourceThrough
                ? formatSourceDate(data.sourceThrough)
                : "the latest publication"}
              .
              {data.selectedWeek?.isPartial && timeView === "week"
                ? " Current week shows week to date through the latest published business day."
                : ""}
            </p>
            <section className={styles.currentGrid}>
              <article className={styles.heroCard}>
                <div className={styles.cardHeading}>
                  <strong>
                    Drink mix by {measureNoun(measure)} · {selectionLabel}
                    {selectedRange
                      ? ` · ${formatWeekRange(selectedRange.start, selectedRange.end)}`
                      : ""}
                  </strong>
                  <span>
                    {formatMeasure(classifiedTotal(selected, measure), measure)}{" "}
                    {measure === "quantity" ? "drinks" : ""}
                  </span>
                </div>
                {hasClassifiedActivity(selected, measure) ? (
                  <>
                    <div className={styles.heroStats}>
                      <div>
                        <b>
                          HOT <span aria-hidden="true">♨</span>
                        </b>
                        <strong>
                          {percent(classifiedShare(selected, "hot", measure))}
                        </strong>
                        <span>
                          {formatMeasure(
                            metricValue(selected.hot, measure),
                            measure,
                          )}{" "}
                          {measure === "quantity" ? "drinks" : ""}
                        </span>
                      </div>
                      <div>
                        <b>
                          COLD <span aria-hidden="true">❄</span>
                        </b>
                        <strong>
                          {percent(classifiedShare(selected, "cold", measure))}
                        </strong>
                        <span>
                          {formatMeasure(
                            metricValue(selected.cold, measure),
                            measure,
                          )}{" "}
                          {measure === "quantity" ? "drinks" : ""}
                        </span>
                      </div>
                    </div>
                    <SplitBar aggregate={selected} measure={measure} />
                  </>
                ) : (
                  <EmptyCard
                    message={`No classified drinks were found for ${selectedStoreName} in this ${timeView}.`}
                  />
                )}
              </article>
              <div className={styles.sideCards}>
                <article>
                  <span>Cold share vs. prior {timeView}</span>
                  <strong>
                    {delta === null
                      ? "—"
                      : `${delta >= 0 ? "+" : ""}${delta.toFixed(1)} pp`}
                  </strong>
                  <small>
                    {prior
                      ? `${percent(classifiedShare(prior, "cold", measure))} cold ${"periodNumber" in prior ? `P${prior.periodNumber} · ${formatWeekRange(prior.dataStartDate, prior.dataThrough)}` : formatWeekRange(prior.weekStart, prior.weekEnd)}`
                      : timeView === "week" && data.selectedWeek?.isPartial
                        ? "Week to date · comparison resumes after the week is complete"
                        : `No prior ${timeView} available`}
                  </small>
                </article>
                <article>
                  <span>Unclassified drinks</span>
                  <strong>
                    {formatMeasure(selected.unclassified.quantity, "quantity")}{" "}
                    <small>
                      ({percent(unclassifiedQuantityShare(selected))})
                    </small>
                  </strong>
                  <small className={styles.coverageLine}>
                    Temperature coverage{" "}
                    {percent(selected.mappingCoveragePercent)} ·{" "}
                    {selected.classifiedLineCount.toLocaleString()} of{" "}
                    {(
                      selected.classifiedLineCount +
                      selected.unclassifiedLineCount
                    ).toLocaleString()}{" "}
                    lines classified
                  </small>
                  <button type="button" onClick={() => setReviewOpen(true)}>
                    Review unclassified items
                  </button>
                </article>
              </div>
            </section>

            <section className={styles.periodCard}>
              <div className={styles.periodHeading}>
                <h2>
                  Hot / cold mix by {measureNoun(measure)} ·{" "}
                  {timeView === "week"
                    ? "Last 12 weeks"
                    : `${selectedFiscalYear} year to date by period`}
                </h2>
                <MixLegend />
              </div>
              {trend.length ? (
                <>
                  <div className={styles.periodChart}>
                    {trend.map((point) => {
                      const hot = classifiedShare(
                        point.aggregate,
                        "hot",
                        measure,
                      );
                      const cold = classifiedShare(
                        point.aggregate,
                        "cold",
                        measure,
                      );
                      const hasData =
                        displayClassifiedTotal(point.aggregate, measure) > 0;
                      return (
                        <div
                          className={styles.periodColumn}
                          key={point.key}
                          title={`${point.description}: ${hasData ? `${percent(hot)} hot, ${percent(cold)} cold` : "No classified quantity or sales"}`}
                          aria-label={`${point.description}: ${hasData ? `${percent(hot)} hot, ${percent(cold)} cold` : "No classified quantity or sales"}`}
                        >
                          <div>
                            <span
                              className={styles.coldFill}
                              style={{ height: `${cold}%` }}
                            />
                            <span
                              className={styles.hotFill}
                              style={{ height: `${hot}%` }}
                            />
                            {cold > 0 ? (
                              <b
                                className={styles.coldTrendLabel}
                                style={{ top: `${Math.max(7, cold / 2)}%` }}
                              >
                                {percent(cold)}
                              </b>
                            ) : null}
                            {hot > 0 ? (
                              <b
                                className={styles.hotTrendLabel}
                                style={{
                                  top: `${Math.min(93, cold + hot / 2)}%`,
                                }}
                              >
                                {percent(hot)}
                              </b>
                            ) : null}
                          </div>
                          <small>{point.label}</small>
                        </div>
                      );
                    })}
                  </div>
                  {timeView === "week" ? (
                    <p className={styles.tableNote}>
                      The 12-week window ends with the selected week. WTD = week
                      to date; only published business days are included.
                    </p>
                  ) : null}
                </>
              ) : (
                <EmptyCard
                  message={`${timeView === "week" ? "Weekly" : "Fiscal period"} totals have not been published yet.`}
                />
              )}
            </section>

            <ItemBreakdown items={data.items} measure={measure} />
            <StoreBreakdown stores={data.storeBreakdown} measure={measure} />
          </>
        ) : null}

        {canManageData ? (
          <DataStatusModal
            open={statusOpen}
            onClose={() => setStatusOpen(false)}
            onPublished={retry}
          />
        ) : null}

        {reviewOpen ? (
          <div
            className={styles.modalBackdrop}
            role="presentation"
            onMouseDown={(event) => {
              if (event.currentTarget === event.target) setReviewOpen(false);
            }}
          >
            <section
              className={`${styles.modal} ${styles.unclassifiedModal}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby="unclassified-title"
            >
              <header>
                <div>
                  <h2 id="unclassified-title">Unclassified drinks</h2>
                  <p>
                    Items sold in the selected {timeView} with an unmapped
                    product or a missing or conflicting temperature modifier.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setReviewOpen(false)}
                >
                  <i className="ri-close-line" />
                </button>
              </header>
              {data?.unclassifiedItems.length ? (
                <UnclassifiedItemsTable items={data.unclassifiedItems} />
              ) : (
                <EmptyCard message="No unclassified item detail was returned for this selection." />
              )}
              <footer>
                Copy the table to share with operations for mapping review.
                Approved mapping changes appear after the next successful daily
                refresh.
              </footer>
            </section>
          </div>
        ) : null}
      </main>
    </Fragment>
  );
}
