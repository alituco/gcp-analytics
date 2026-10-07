import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { getDbacSales, getFiscalCalendar } from "./api";
import {
  fiscalRange,
  matchingFiscalPeriod,
  type FiscalCalendar,
} from "./fiscalPeriods";
import { RankedItemBars, TrendChart } from "./Charts";
import { DateRangePicker } from "./DateRangePicker";
import { OrdersDrawer } from "./OrdersDrawer";
import { Overview } from "./Overview";
import { ChannelReview } from "./ChannelReview";
import { CHANNELS, CHANNEL_LABELS } from "./channelMapping";
import { SalesInfo } from "./SalesInfo";
import { Delta } from "./MetricChange";
import { SalesSkeleton, Skeleton } from "./LoadingSkeleton";
import {
  financialCoverageNotice,
  sumKnownValues,
} from "./financialPresentation";
import type {
  BusinessChannel,
  DbacFilters,
  DbacPayment,
  DbacSalesResponse,
  DbacSource,
} from "./types";
import {
  DATE_PRESETS,
  filterAndSortItems,
  formatDate,
  formatMoney,
  formatQuantity,
  itemLabel,
  PAYMENT_OPTIONS,
  presetRange,
  salesQuery,
  todayInTimezone,
  validDateRange,
  type DatePreset,
  type ItemMetric,
  type ItemSort,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

function DateControls({
  preset,
  setPreset,
  filters,
  setFilters,
  firstOrderDate,
  onCustom,
}: {
  preset: DatePreset;
  setPreset: (value: DatePreset) => void;
  filters: DbacFilters;
  setFilters: (value: DbacFilters) => void;
  firstOrderDate?: string | null;
  onCustom: (mode: "period" | "custom") => void;
}) {
  return (
    <div className={styles.dateControls}>
      <div className={styles.presets} role="group" aria-label="Date range">
        {filters.fiscalPeriod && (
          <button
            className={styles.activePill}
            aria-pressed="true"
            onClick={() => onCustom("period")}
          >
            FY{filters.fiscalPeriod.replace("-", " · ")}
          </button>
        )}
        {DATE_PRESETS.map((value) => (
          <button
            key={value}
            aria-pressed={!filters.fiscalPeriod && preset === value}
            className={
              !filters.fiscalPeriod && preset === value
                ? styles.activePill
                : styles.pill
            }
            onClick={() => {
              if (value === "Custom") {
                onCustom("custom");
                return;
              }
              setPreset(value);
              setFilters({
                ...filters,
                fiscalPeriod: undefined,
                ...presetRange(
                  value,
                  todayInTimezone(),
                  firstOrderDate && firstOrderDate > "2024-01-01"
                    ? firstOrderDate
                    : "2024-01-01",
                ),
              });
            }}
          >
            {value}
          </button>
        ))}
      </div>
    </div>
  );
}

function Items({
  data,
  filterKey,
  dateControls,
}: {
  data: DbacSalesResponse;
  filterKey: string;
  dateControls: ReactNode;
}) {
  const [metric, setMetric] = useState<ItemMetric>("netSales");
  const [selected, setSelected] = useState("all");
  const [tableOpen, setTableOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ItemSort>("netSales");
  const [descending, setDescending] = useState(true);
  const selectedItem = data.items.find((item) => item.id === selected);
  const effectiveSelection = selectedItem ? selected : "all";
  const items = useMemo(
    () =>
      filterAndSortItems(
        selectedItem ? [selectedItem] : data.items,
        query,
        sort,
        descending,
      ),
    [data.items, selectedItem, query, sort, descending],
  );
  const hasYear = data.coverage.itemComparisonAvailable;
  const events = data.financialBasis === "sales_events";
  const coverageNotice = financialCoverageNotice(data, true);
  const currentComplete = !events || data.coverage.financialComplete === true;
  const comparisonComplete =
    !events || data.coverage.itemComparisonFinancialComplete === true;
  const itemQuantity = !currentComplete
    ? null
    : selectedItem
      ? selectedItem.quantity
      : sumKnownValues(data.items.map((item) => item.quantity));
  const itemComparisonQuantity =
    hasYear && comparisonComplete
      ? selectedItem
        ? selectedItem.comparisonQuantity
        : sumKnownValues(data.items.map((item) => item.comparisonQuantity))
      : null;
  const allItemNet =
    data.capabilities.itemNetSales && currentComplete
      ? sumKnownValues(data.items.map((item) => item.netSales))
      : null;
  const itemNet = !currentComplete
    ? null
    : selectedItem
      ? selectedItem.netSales
      : allItemNet;
  const itemComparisonNet =
    data.capabilities.itemNetSales && hasYear && comparisonComplete
      ? selectedItem
        ? selectedItem.comparisonNetSales
        : sumKnownValues(data.items.map((item) => item.comparisonNetSales))
      : null;
  const chartPoints =
    selectedItem?.series.map((point) => ({
      date: point.date,
      comparisonDate: point.comparisonDate,
      value: metric === "quantity" ? point.quantity : point.netSales,
      comparison:
        metric === "quantity"
          ? point.comparisonQuantity
          : point.comparisonNetSales,
    })) ?? [];
  const sortColumn = (key: ItemSort) => {
    if (sort === key) setDescending((value) => !value);
    else {
      setSort(key);
      setDescending(key !== "title");
    }
  };
  const columns: { key: ItemSort; title: string }[] = [
    { key: "title", title: "Item / variant" },
    { key: "quantity", title: "Quantity" },
    { key: "netSales", title: "Net sales" },
    { key: "change", title: "vs last year" },
  ];
  return (
    <div className={styles.itemsGrid}>
      <section className={styles.section}>
        <h2>Item performance</h2>
        <p className={styles.note}>
          {formatDate(data.filters.start)} – {formatDate(data.filters.end)} ·
          {data.itemComparisonPeriod ? (
            <>
              {" "}
              Compared with {formatDate(data.itemComparisonPeriod.start)} –{" "}
              {formatDate(data.itemComparisonPeriod.end)}
            </>
          ) : (
            " Fiscal comparison unavailable"
          )}
        </p>
        <div className={styles.itemMetrics}>
          <div>
            <span>Net sales</span>
            <strong>{formatMoney(itemNet, data.currency)}</strong>
            <small>
              <Delta value={itemNet} previous={itemComparisonNet} />
            </small>
          </div>
          <div>
            <span>Quantity</span>
            <strong>{formatQuantity(itemQuantity)}</strong>
            <small>
              <Delta value={itemQuantity} previous={itemComparisonQuantity} />
            </small>
          </div>
          <div>
            <span>{selectedItem ? "Share of net sales" : "Items"}</span>
            <strong>
              {selectedItem
                ? allItemNet != null && allItemNet > 0 && itemNet != null
                  ? `${((itemNet / allItemNet) * 100).toFixed(1)}%`
                  : "—"
                : formatQuantity(data.items.length)}
            </strong>
            <small className={styles.muted}>
              {selectedItem
                ? [
                    selectedItem.variantTitle === "Default Title"
                      ? null
                      : selectedItem.variantTitle,
                    selectedItem.sku,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : events
                  ? "Product variants and adjustments"
                  : "Product variants"}
            </small>
          </div>
        </div>
        {coverageNotice && (
          <p className={styles.financialCoverage} role="status">
            {coverageNotice}
          </p>
        )}
        <div className={styles.itemDateControls}>{dateControls}</div>
        {!hasYear && !coverageNotice && (
          <p className={styles.sourceUnavailable}>
            Last-year comparison unavailable.
          </p>
        )}
      </section>
      <section className={styles.section} aria-labelledby="dbac-item-chart">
        <div className={styles.chartToolbar}>
          <div>
            <h2 id="dbac-item-chart">
              {selectedItem
                ? selectedItem.title
                : metric === "quantity"
                  ? "Quantity by item"
                  : "Net sales by item"}
            </h2>
            <p className={styles.note}>
              {selectedItem
                ? `${selectedItem.variantTitle === "Default Title" ? "" : (selectedItem.variantTitle ?? "")}${selectedItem.variantTitle && selectedItem.variantTitle !== "Default Title" ? " · " : ""}Compared with the same period last year`
                : `All ${data.items.length} items, ranked by ${metric === "quantity" ? "quantity" : "net sales"}. Select a product to see its trend.`}
            </p>
          </div>
          <div className={styles.itemControls}>
            <label className={styles.srOnly} htmlFor="dbac-item-select">
              Item or variant
            </label>
            <select
              id="dbac-item-select"
              value={effectiveSelection}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="all">All items ({data.items.length})</option>
              {[...data.items]
                .sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)))
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {itemLabel(item)}
                    {item.sku ? ` · ${item.sku}` : ""}
                  </option>
                ))}
            </select>
            <div
              className={styles.segmented}
              role="group"
              aria-label="Item chart metric"
            >
              <button
                aria-pressed={metric === "netSales"}
                onClick={() => setMetric("netSales")}
              >
                Net sales
              </button>
              <button
                aria-pressed={metric === "quantity"}
                onClick={() => setMetric("quantity")}
              >
                Quantity
              </button>
            </div>
          </div>
        </div>
        {selectedItem ? (
          <TrendChart
            key={`${filterKey}:${selectedItem.id}:${metric}`}
            points={chartPoints}
            metric={metric}
            currency={data.currency}
            emptyMessage={
              coverageNotice && data.coverage.financialComplete !== true
                ? "Financial history is incomplete for these dates."
                : undefined
            }
            comparisonLabel="Same period last year"
            label={`${itemLabel(selectedItem)} ${metric === "quantity" ? "quantity" : "net sales"} trend against last year`}
          />
        ) : (
          <RankedItemBars
            items={data.items}
            metric={metric}
            currency={data.currency}
            showComparison={hasYear}
            onSelect={setSelected}
          />
        )}
        <p className={styles.note}>
          {selectedItem
            ? "Current dates on the x-axis; last year follows the matching dates."
            : "Both bars use the same scale. Click an item or use the selector to compare its trend with last year."}
        </p>
        <div className={styles.tableToggle}>
          <button
            className={styles.textButton}
            aria-expanded={tableOpen}
            aria-controls="dbac-items-table"
            onClick={() => setTableOpen((open) => !open)}
          >
            {tableOpen ? "Hide item table" : "Show item table"}
          </button>
          <span className={styles.muted}>
            {data.currency ?? "Currency unavailable"} · CT
          </span>
        </div>
        {tableOpen && (
          <div id="dbac-items-table">
            <div className={styles.tableSearch}>
              <label className={styles.srOnly} htmlFor="dbac-item-search">
                Search item, variant or SKU
              </label>
              <input
                id="dbac-item-search"
                type="search"
                value={query}
                placeholder="Search item, variant or SKU"
                onChange={(event) => setQuery(event.target.value)}
              />
              <span className={styles.muted}>
                {formatQuantity(items.length)} matches
              </span>
            </div>
            <div
              className={styles.tableScroll}
              tabIndex={0}
              role="region"
              aria-label="Sortable items table"
            >
              <table className={styles.itemsTable}>
                <thead>
                  <tr>
                    {columns.map((column) => (
                      <th
                        key={column.key}
                        className={
                          column.key === "title" ? undefined : styles.numeric
                        }
                        aria-sort={
                          sort !== column.key
                            ? "none"
                            : descending
                              ? "descending"
                              : "ascending"
                        }
                      >
                        <button
                          className={styles.sortButton}
                          onClick={() => sortColumn(column.key)}
                        >
                          {column.title}
                          {sort === column.key
                            ? descending
                              ? " ↓"
                              : " ↑"
                            : ""}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <th scope="row">
                        <button
                          className={styles.itemLink}
                          onClick={() => {
                            setSelected(item.id);
                            document
                              .getElementById("dbac-item-select")
                              ?.focus();
                          }}
                        >
                          {item.title}
                        </button>
                        <small>
                          {[
                            item.variantTitle === "Default Title"
                              ? null
                              : item.variantTitle,
                            item.sku,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "No SKU captured"}
                        </small>
                      </th>
                      <td className={styles.numeric}>
                        {formatQuantity(item.quantity)}
                      </td>
                      <td className={styles.numeric}>
                        {formatMoney(item.netSales, data.currency)}
                      </td>
                      <td className={styles.numeric}>
                        <Delta
                          value={item.netSales}
                          previous={item.comparisonNetSales}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!items.length && (
              <p className={styles.empty}>No items match your search.</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function DbacSalesDashboard() {
  const { checking } = useRequireAnalyticsModule("dbac-sales");
  const [tab, setTab] = useState<"overview" | "items" | "review">("overview");
  const [includeFreight, setIncludeFreight] = useState(false);
  const [preset, setPreset] = useState<DatePreset>("1M");
  const [filters, setFilters] = useState<DbacFilters>(() => ({
    dateBasis: "invoice",
    ...presetRange("1M", todayInTimezone()),
    comparison: "yoy",
    source: "all",
    payments: [...PAYMENT_OPTIONS],
  }));
  const invoiceMode = filters.invoiceValues === true;
  const [data, setData] = useState<DbacSalesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [ordersSource, setOrdersSource] = useState<DbacSource | null>(null);
  const [ordersChannel, setOrdersChannel] = useState<BusinessChannel | null>(
    null,
  );
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [dateMode, setDateMode] = useState<"period" | "custom">("period");
  const [calendar, setCalendar] = useState<FiscalCalendar | null>(null);
  const [calendarError, setCalendarError] = useState("");
  const [calendarRetry, setCalendarRetry] = useState(0);
  const initializedCalendar = useRef(false);
  const paymentRef = useRef<HTMLDivElement>(null);
  const filterKey = salesQuery(filters).toString();
  const validRange = validDateRange(filters.start, filters.end);
  const current =
    data && salesQuery(data.filters).toString() === filterKey ? data : null;

  useEffect(() => {
    if (checking) return;
    const controller = new AbortController();
    setCalendarError("");
    setLoading(true);
    void getFiscalCalendar(controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        const currentPeriod = body.periods.find(
          (period) => period.start <= body.today && period.end >= body.today,
        );
        if (!currentPeriod)
          throw new Error(
            "The fiscal calendar does not cover today. Please update the brand calendar.",
          );
        setCalendar(body);
        if (!initializedCalendar.current) {
          initializedCalendar.current = true;
          setFilters((previous) => ({
            ...previous,
            ...fiscalRange(currentPeriod, body.today),
          }));
          setPreset("Custom");
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setCalendarError(
            error instanceof Error
              ? error.message
              : "Unable to load fiscal periods.",
          );
        }
      });
    return () => controller.abort();
  }, [checking, calendarRetry]);

  useEffect(() => {
    if (checking || !calendar || !validRange) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    void getDbacSales(filters, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setData(body);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error ? e.message : "Unable to load Shopify sales.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // filterKey represents every filter, with deterministic payment ordering.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking, calendar, validRange, filterKey, refresh]);

  useEffect(() => {
    if (!paymentOpen) return;
    const close = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !paymentRef.current?.contains(event.target)
      )
        setPaymentOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [paymentOpen]);

  const selectSource = (source: DbacSource) =>
    setFilters({ ...filters, source });
  const selectChannel = (businessChannel: "all" | BusinessChannel) =>
    setFilters({ ...filters, businessChannel });
  const dateControls = (
    <DateControls
      preset={preset}
      setPreset={setPreset}
      filters={filters}
      setFilters={setFilters}
      firstOrderDate={data?.coverage.firstOrderDate}
      onCustom={(mode) => {
        setPaymentOpen(false);
        setDateMode(mode);
        setDateOpen(true);
      }}
    />
  );
  const openOrders = (source?: DbacSource) => {
    setOrdersSource(source ?? null);
    setOrdersChannel(null);
    setOrdersOpen(true);
  };
  const openChannelOrders = (channel?: BusinessChannel) => {
    setOrdersSource(null);
    setOrdersChannel(channel ?? null);
    setOrdersOpen(true);
  };
  const paymentLabel =
    filters.payments.length === PAYMENT_OPTIONS.length
      ? "All"
      : filters.payments.length === 0
        ? "None"
        : filters.payments.length === 3 &&
            ["paid", "partially_refunded", "refunded"].every((status) =>
              filters.payments.includes(status as DbacPayment),
            )
          ? "Excl. pending"
          : `${filters.payments.length} statuses`;
  return (
    <div className={styles.dashboard}>
      <div className={styles.pageHeading}>
        <div className={styles.pageTitle}>
          <h1>Shopify Sales</h1>
          <SalesInfo data={current} itemsView={tab === "items"} />
        </div>
        <div className={styles.headingControls}>
          <DateRangePicker
            range={filters}
            open={dateOpen}
            setOpen={(open) => {
              if (open) setDateMode(filters.fiscalPeriod ? "period" : "custom");
              setDateOpen(open);
            }}
            initialMode={dateMode}
            calendar={calendar}
            onApplyFiscal={(period) => {
              setPreset("Custom");
              setFilters((previous) => ({
                ...previous,
                ...fiscalRange(period, calendar!.today),
              }));
            }}
            onApply={(range) => {
              setPreset("Custom");
              const match = matchingFiscalPeriod(
                calendar?.periods ?? [],
                range,
              );
              setFilters((currentFilters) => ({
                ...currentFilters,
                ...range,
                fiscalPeriod: match?.key,
              }));
            }}
          />
          <label className={styles.brandSelector}>
            <span>Brand</span>
            <select aria-label="Brand" defaultValue="dunn_brothers">
              <option value="dunn_brothers">Dunn Brothers</option>
            </select>
          </label>
        </div>
      </div>
      <header className={styles.header}>
        <nav
          className={styles.tabs}
          role="tablist"
          aria-label="Shopify sales views"
        >
          {(
            [
              ["overview", "Overview"],
              ["items", "Items"],
              ["review", "Needs review"],
            ] as const
          ).map(([value, label], index, tabs) => (
            <button
              key={value}
              id={`dbac-${value}-tab`}
              role="tab"
              aria-selected={tab === value}
              aria-controls="dbac-panel"
              tabIndex={tab === value ? 0 : -1}
              onClick={() => setTab(value)}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? tabs.length - 1
                      : (index +
                          (event.key === "ArrowRight" ? 1 : -1) +
                          tabs.length) %
                        tabs.length;
                setTab(tabs[next][0]);
                document.getElementById(`dbac-${tabs[next][0]}-tab`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        <div
          className={styles.filters}
          style={tab === "review" ? { display: "none" } : undefined}
        >
          <label className={styles.selectLabel}>
            Channel
            <select
              aria-label="Channel"
              value={filters.businessChannel ?? "all"}
              style={{
                width:
                  !filters.businessChannel || filters.businessChannel === "all"
                    ? 42
                    : 110,
              }}
              onChange={(event) =>
                selectChannel(event.target.value as "all" | BusinessChannel)
              }
            >
              <option value="all">All</option>
              {CHANNELS.map((channel) => (
                <option
                  key={channel}
                  value={channel}
                  disabled={!current?.capabilities.channelMapping}
                >
                  {CHANNEL_LABELS[channel]}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.selectLabel}>
            Order type
            <select
              aria-label="Order type"
              style={{
                width:
                  filters.source === "subscriptions"
                    ? 106
                    : filters.source === "draft_orders"
                      ? 164
                      : filters.source === "shop"
                        ? 48
                        : 42,
              }}
              value={filters.source}
              onChange={(event) =>
                selectSource(event.target.value as DbacSource)
              }
              title={
                !current?.capabilities.sourceFiltering
                  ? "Order type is unavailable in captured data."
                  : undefined
              }
            >
              <option value="all">All</option>
              <option
                value="shop"
                disabled={!current?.capabilities.sourceFiltering}
              >
                Shop
              </option>
              <option
                value="subscriptions"
                disabled={!current?.capabilities.sourceFiltering}
              >
                Subscriptions
              </option>
              <option
                value="draft_orders"
                disabled={!current?.capabilities.sourceFiltering}
              >
                Draft-created orders
              </option>
            </select>
          </label>
          <div
            className={styles.paymentFilter}
            ref={paymentRef}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setPaymentOpen(false);
                paymentRef.current?.querySelector("button")?.focus();
              }
            }}
          >
            <button
              className={styles.button}
              aria-expanded={paymentOpen}
              aria-controls="dbac-payment-options"
              onClick={() => setPaymentOpen((open) => !open)}
            >
              Payment <strong>{paymentLabel}</strong> ▾
            </button>
            {paymentOpen && (
              <div id="dbac-payment-options" className={styles.paymentMenu}>
                <div className={styles.paymentActions}>
                  <button
                    className={styles.textButton}
                    onClick={() =>
                      setFilters({ ...filters, payments: [...PAYMENT_OPTIONS] })
                    }
                  >
                    Select all
                  </button>
                  <button
                    className={styles.textButton}
                    onClick={() => setFilters({ ...filters, payments: [] })}
                  >
                    Clear
                  </button>
                </div>
                {PAYMENT_OPTIONS.map((status) => (
                  <label key={status}>
                    <input
                      type="checkbox"
                      checked={filters.payments.includes(status)}
                      onChange={() => {
                        const payments: DbacPayment[] =
                          filters.payments.includes(status)
                            ? filters.payments.filter(
                                (payment) => payment !== status,
                              )
                            : [...filters.payments, status];
                        setFilters({ ...filters, payments });
                      }}
                    />
                    {status.replaceAll("_", " ")}
                  </label>
                ))}
              </div>
            )}
          </div>
          {tab !== "review" && (
            <div
              className={styles.segmented}
              role="group"
              aria-label="Reporting dates"
            >
              <button
                type="button"
                aria-pressed={filters.dateBasis === "invoice"}
                onClick={() => setFilters({ ...filters, dateBasis: "invoice" })}
                title="Use recorded invoice dates, with order dates as fallback"
              >
                Invoice dates
              </button>
              <button
                type="button"
                aria-pressed={filters.dateBasis === "sales"}
                onClick={() => setFilters({ ...filters, dateBasis: "sales" })}
                title="Use Shopify sales and reversal dates"
              >
                Sales dates
              </button>
            </div>
          )}
          {tab === "overview" && (
            <div
              className={styles.segmented}
              role="group"
              aria-label="Overview comparison"
            >
              <button
                aria-pressed={filters.comparison === "prior"}
                onClick={() => setFilters({ ...filters, comparison: "prior" })}
              >
                {filters.fiscalPeriod ? "Previous period" : "Prior period"}
              </button>
              <button
                aria-pressed={filters.comparison === "yoy"}
                onClick={() => setFilters({ ...filters, comparison: "yoy" })}
              >
                {filters.fiscalPeriod ? "Same period LY" : "Last year"}
              </button>
            </div>
          )}
        </div>
        <button
          className={styles.syncStatus}
          disabled={loading}
          onClick={() => setRefresh((n) => n + 1)}
          aria-label="Refresh sales"
          title={
            current?.updatedAt
              ? `Updated ${new Intl.DateTimeFormat("en-US", { timeZone: current.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(current.updatedAt))}`
              : "Refresh sales"
          }
        >
          {!loading && <i />}
          {loading ? (
            <Skeleton width={115} height={12} />
          ) : current?.updatedAt ? (
            `Updated ${new Intl.DateTimeFormat("en-US", { timeZone: current.timezone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(current.updatedAt))}`
          ) : (
            "Refresh"
          )}
        </button>
      </header>
      {calendarError && (
        <div className={styles.error} role="alert">
          {calendarError}{" "}
          <button
            className={styles.button}
            onClick={() => setCalendarRetry((value) => value + 1)}
          >
            Retry calendar
          </button>
        </div>
      )}
      {(!validRange || error) && (
        <div className={styles.recoveryDates}>{dateControls}</div>
      )}
      {!validRange && (
        <p className={styles.error} role="alert">
          Choose valid start and end dates; the start must be on or before the
          end.
        </p>
      )}
      <div
        id="dbac-panel"
        role="tabpanel"
        aria-labelledby={
          tab === "overview"
            ? "dbac-overview-tab"
            : tab === "review"
              ? "dbac-review-tab"
              : "dbac-items-tab"
        }
        aria-busy={loading}
      >
        {tab === "review" && !checking && (
          <ChannelReview onChanged={() => setRefresh((n) => n + 1)} />
        )}
        {tab !== "review" &&
          validRange &&
          !calendarError &&
          (checking || loading || (!current && !error)) && (
            <SalesSkeleton
              invoiceMode={invoiceMode}
              tab={tab}
              dateControls={dateControls}
              includeFreight={includeFreight}
            />
          )}
        {tab !== "review" && validRange && error && (
          <div className={`${styles.section} ${styles.error}`} role="alert">
            <h2>Couldn’t load sales</h2>
            <p>{error}</p>
            <button
              className={styles.button}
              onClick={() => setRefresh((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}
        {tab !== "review" && validRange && current && !loading && (
          <>
            {current.warnings.some((warning) =>
              warning.startsWith(
                "Financial totals are unavailable because currency",
              ),
            ) && (
              <p className={styles.financialCoverage} role="status">
                Sales amounts unavailable: currency could not be confirmed.
              </p>
            )}
            {current.warnings.some((warning) =>
              warning.startsWith(
                "Net sales are unavailable for orders without confirmed tax-exclusive",
              ),
            ) && (
              <p className={styles.financialCoverage} role="status">
                Some net sales are unavailable: tax amounts could not be
                confirmed.
              </p>
            )}
            {filters.source !== "all" &&
              current.warnings.some((warning) =>
                warning.includes(
                  "Source-filtered results omit unclassified orders",
                ),
              ) && (
                <p className={styles.financialCoverage} role="status">
                  Some orders have unknown sources and are excluded from this
                  filter.
                </p>
              )}
            {current.current.orders === 0 &&
              current.financialBasis !== "sales_events" && (
                <p className={styles.empty} role="status">
                  No orders match this date range and payment selection.
                </p>
              )}
            {tab === "overview" ? (
              <Overview
                invoiceMode={invoiceMode}
                onInvoiceChange={(invoiceValues) =>
                  setFilters((previous) => ({ ...previous, invoiceValues }))
                }
                includeFreight={includeFreight}
                onFreightChange={setIncludeFreight}
                data={current}
                filters={filters}
                onSource={selectSource}
                openOrders={openOrders}
                onChannel={selectChannel}
                openChannelOrders={openChannelOrders}
                onReview={() => setTab("review")}
                dateControls={dateControls}
              />
            ) : (
              <Items
                data={current}
                filterKey={filterKey}
                dateControls={dateControls}
              />
            )}
          </>
        )}
      </div>
      {ordersOpen && current && (
        <OrdersDrawer
          invoiceMode={invoiceMode}
          filters={{
            ...filters,
            ...(ordersSource ? { source: ordersSource } : {}),
            ...(ordersChannel ? { businessChannel: ordersChannel } : {}),
          }}
          shopDomain={current.shopDomain}
          financialBasis={current.financialBasis}
          onClose={() => setOrdersOpen(false)}
        />
      )}
    </div>
  );
}
