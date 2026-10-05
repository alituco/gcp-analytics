import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { getDbacSales } from "./api";
import { RankedItemBars, TrendChart } from "./Charts";
import { DateRangePicker } from "./DateRangePicker";
import { OrdersDrawer } from "./OrdersDrawer";
import { Overview } from "./Overview";
import { Delta } from "./MetricChange";
import { SalesSkeleton, Skeleton } from "./LoadingSkeleton";
import {
  financialCoverageNotice,
  sumKnownValues,
} from "./financialPresentation";
import type {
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
  onCustom: () => void;
}) {
  return (
    <div className={styles.dateControls}>
      <div className={styles.presets} role="group" aria-label="Date range">
        {DATE_PRESETS.map((value) => (
          <button
            key={value}
            aria-pressed={preset === value}
            className={preset === value ? styles.activePill : styles.pill}
            onClick={() => {
              if (value === "Custom") {
                onCustom();
                return;
              }
              setPreset(value);
              setFilters({
                ...filters,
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
  notice,
}: {
  data: DbacSalesResponse;
  filterKey: string;
  dateControls: ReactNode;
  notice: ReactNode;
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
          Compared with {formatDate(data.itemComparisonPeriod.start)} –{" "}
          {formatDate(data.itemComparisonPeriod.end)}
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
        {events && (
          <p className={styles.note}>
            Item sales and quantities follow their recorded activity dates,
            including returns.
          </p>
        )}
        {notice}
        <div className={styles.itemDateControls}>{dateControls}</div>
        {!hasYear && (
          <p className={styles.sourceUnavailable}>
            Same-period-last-year item data is unavailable.
            {currentComplete && " Current values remain visible."}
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
  const [tab, setTab] = useState<"overview" | "items">("overview");
  const [preset, setPreset] = useState<DatePreset>("1M");
  const [filters, setFilters] = useState<DbacFilters>(() => ({
    ...presetRange("1M", todayInTimezone()),
    comparison: "prior",
    source: "all",
    payments: [...PAYMENT_OPTIONS],
  }));
  const [data, setData] = useState<DbacSalesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [ordersSource, setOrdersSource] = useState<DbacSource | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const paymentRef = useRef<HTMLDivElement>(null);
  const filterKey = salesQuery(filters).toString();
  const validRange = validDateRange(filters.start, filters.end);
  const current =
    data && salesQuery(data.filters).toString() === filterKey ? data : null;
  const isMetricNote = (warning: string) =>
    [
      "Financials are",
      "Item net sales",
      "Gross sales reconstruct",
      "Capture coverage is",
    ].some((prefix) => warning.startsWith(prefix));
  const visibleWarnings =
    current?.warnings.filter((warning) => !isMetricNote(warning)) ?? [];
  const metricNotes = current?.warnings.filter(isMetricNote) ?? [];

  useEffect(() => {
    if (checking || !validRange) return;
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
  }, [checking, validRange, filterKey, refresh]);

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
  const dateControls = (
    <DateControls
      preset={preset}
      setPreset={setPreset}
      filters={filters}
      setFilters={setFilters}
      firstOrderDate={data?.coverage.firstOrderDate}
      onCustom={() => {
        setPaymentOpen(false);
        setDateOpen(true);
      }}
    />
  );
  const notice =
    visibleWarnings.length > 0 ? (
      <details className={styles.inlineNotice}>
        <summary>
          {current?.capabilities.sourceFiltering
            ? `${visibleWarnings.length} data ${visibleWarnings.length === 1 ? "note" : "notes"}`
            : "Source labels unavailable; orders remain included in All."}
        </summary>
        {visibleWarnings.map((warning) => (
          <p key={warning}>{warning}</p>
        ))}
      </details>
    ) : null;
  const openOrders = (source?: DbacSource) => {
    setOrdersSource(source ?? null);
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
        <h1>Shopify Sales</h1>
        <div className={styles.headingControls}>
          <DateRangePicker
            range={filters}
            open={dateOpen}
            setOpen={setDateOpen}
            onApply={(range) => {
              setPreset("Custom");
              setFilters((currentFilters) => ({ ...currentFilters, ...range }));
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
          <button
            id="dbac-overview-tab"
            role="tab"
            aria-selected={tab === "overview"}
            aria-controls="dbac-panel"
            tabIndex={tab === "overview" ? 0 : -1}
            onClick={() => setTab("overview")}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") {
                setTab("items");
                document.getElementById("dbac-items-tab")?.focus();
              }
            }}
          >
            Overview
          </button>
          <button
            id="dbac-items-tab"
            role="tab"
            aria-selected={tab === "items"}
            aria-controls="dbac-panel"
            tabIndex={tab === "items" ? 0 : -1}
            onClick={() => setTab("items")}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                setTab("overview");
                document.getElementById("dbac-overview-tab")?.focus();
              }
            }}
          >
            Items
          </button>
        </nav>
        <div className={styles.filters}>
          <label className={styles.selectLabel}>
            Order type
            <select
              aria-label="Order type"
              style={{
                width:
                  filters.source === "subscriptions"
                    ? 106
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
                Prior period
              </button>
              <button
                aria-pressed={filters.comparison === "yoy"}
                onClick={() => setFilters({ ...filters, comparison: "yoy" })}
              >
                Last year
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
          tab === "overview" ? "dbac-overview-tab" : "dbac-items-tab"
        }
        aria-busy={loading}
      >
        {validRange && (checking || loading || (!current && !error)) && (
          <SalesSkeleton tab={tab} dateControls={dateControls} />
        )}
        {validRange && error && (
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
        {validRange && current && !loading && (
          <>
            {current.current.orders === 0 &&
              current.financialBasis !== "sales_events" && (
                <p className={styles.empty} role="status">
                  No orders match this date range and payment selection.
                </p>
              )}
            {tab === "overview" ? (
              <Overview
                data={current}
                filters={filters}
                onSource={selectSource}
                openOrders={openOrders}
                dateControls={dateControls}
                notice={notice}
              />
            ) : (
              <Items
                data={current}
                filterKey={filterKey}
                dateControls={dateControls}
                notice={notice}
              />
            )}
          </>
        )}
      </div>
      {current && (
        <details className={styles.metricNotes}>
          <summary>About these figures</summary>
          {current.financialBasis === "sales_events" && (
            <>
              <p>
                Sales follow the date of each sale, edit or reversal in Central
                Time. Orders count non-test orders when placed, including
                cancelled orders. An earlier order can contribute a reversal in
                the selected dates without increasing that period’s order count.
              </p>
              <p>
                Sales reversals reduce net merchandise sales and are already
                included in net sales. They are not a second deduction.
                Shipping, taxes and other captured charges are included in total
                sales.
              </p>
              <p>
                AOV is the initial merchandise value after discounts of orders
                placed in the selected dates, before later changes or reversals,
                divided by those orders. Payment filters use the current payment
                status; All includes both paid and unpaid orders.
              </p>
            </>
          )}
          {metricNotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <p>
            Captured order dates:{" "}
            {formatDate(current.coverage.firstOrderDate ?? "2024-01-01")} –{" "}
            {formatDate(current.coverage.lastOrderDate ?? current.filters.end)}.
            Reporting comparisons begin January 2024.
          </p>
        </details>
      )}
      {ordersOpen && current && (
        <OrdersDrawer
          filters={
            ordersSource ? { ...filters, source: ordersSource } : filters
          }
          shopDomain={current.shopDomain}
          financialBasis={current.financialBasis}
          onClose={() => setOrdersOpen(false)}
        />
      )}
    </div>
  );
}
