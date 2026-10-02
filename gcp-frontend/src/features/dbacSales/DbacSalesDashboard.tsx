import { useEffect, useMemo, useRef, useState } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { getDbacSales } from "./api";
import { RankedItemBars, TrendChart } from "./Charts";
import { OrdersDrawer } from "./OrdersDrawer";
import type {
  DbacFilters,
  DbacPayment,
  DbacSalesResponse,
  DbacSource,
  DbacTotals,
} from "./types";
import {
  changeText,
  DATE_PRESETS,
  filterAndSortItems,
  formatDate,
  formatMoney,
  formatQuantity,
  itemLabel,
  PAYMENT_OPTIONS,
  percentChange,
  presetRange,
  salesQuery,
  todayInTimezone,
  validDateRange,
  type DatePreset,
  type ItemMetric,
  type ItemSort,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

function Delta({
  value,
  previous,
  inverse = false,
}: {
  value: number | null | undefined;
  previous: number | null | undefined;
  inverse?: boolean;
}) {
  const delta = percentChange(value, previous);
  return (
    <span
      className={
        delta == null || delta === 0
          ? styles.muted
          : delta > 0 !== inverse
            ? styles.positive
            : styles.negative
      }
    >
      {changeText(value, previous)}
    </span>
  );
}

function DateControls({
  preset,
  setPreset,
  filters,
  setFilters,
  firstOrderDate,
}: {
  preset: DatePreset;
  setPreset: (value: DatePreset) => void;
  filters: DbacFilters;
  setFilters: (value: DbacFilters) => void;
  firstOrderDate?: string | null;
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
              setPreset(value);
              if (value !== "Custom")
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
      {preset === "Custom" && (
        <div className={styles.customDates}>
          <label>
            From
            <input
              type="date"
              value={filters.start}
              max={filters.end || undefined}
              onChange={(event) =>
                setFilters({ ...filters, start: event.target.value })
              }
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={filters.end}
              min={filters.start || undefined}
              onChange={(event) =>
                setFilters({ ...filters, end: event.target.value })
              }
            />
          </label>
        </div>
      )}
    </div>
  );
}

function TotalsCards({
  data,
  openOrders,
}: {
  data: DbacSalesResponse;
  openOrders: () => void;
}) {
  const metrics: {
    key: keyof DbacTotals;
    label: string;
    money?: boolean;
    inverse?: boolean;
    description: string;
  }[] = [
    {
      key: "orders",
      label: "Orders",
      description:
        "Orders created within the selected dates and payment scope.",
    },
    {
      key: "aov",
      label: "AOV",
      money: true,
      description:
        "Average order value: captured net merchandise sales divided by selected orders; excludes shipping and tax.",
    },
    {
      key: "quantity",
      label: "Quantity",
      description:
        "Captured merchandise quantity, using current line quantities where available.",
    },
    {
      key: "grossSales",
      label: "Gross sales",
      money: true,
      description:
        "Original captured merchandise subtotal plus original discounts, before subsequent adjustments.",
    },
    {
      key: "discounts",
      label: "Discounts",
      money: true,
      inverse: true,
      description: "Captured discounts for the selected order cohort.",
    },
    {
      key: "refunds",
      label: "Refunds",
      money: true,
      inverse: true,
      description:
        "Cumulative refunded amount on orders created in this period. This is not refunds issued during the period and may include shipping and tax.",
    },
    {
      key: "shipping",
      label: "Shipping",
      money: true,
      description: "Captured shipping amount on the selected orders.",
    },
    {
      key: "tax",
      label: "Tax",
      money: true,
      description: "Captured tax on the selected orders.",
    },
  ];
  return (
    <div className={styles.metrics}>
      {metrics.map(({ key, label, money, inverse, description }) => (
        <button
          key={key}
          className={styles.metric}
          title={description}
          onClick={openOrders}
        >
          <span>{label}</span>
          <strong>
            {money
              ? formatMoney(data.current[key], data.currency)
              : formatQuantity(data.current[key])}
          </strong>
          <small>
            <Delta
              value={data.current[key]}
              previous={data.comparison?.[key]}
              inverse={inverse}
            />
          </small>
        </button>
      ))}
    </div>
  );
}

function Overview({
  data,
  filters,
  onSource,
  openOrders,
}: {
  data: DbacSalesResponse;
  filters: DbacFilters;
  onSource: (value: DbacSource) => void;
  openOrders: () => void;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const comparisonLabel =
    filters.comparison === "yoy" ? "Same period last year" : "Prior period";
  const points = data.series.map((p) => ({
    date: p.date,
    comparisonDate: p.comparisonDate,
    value: p.netSales,
    comparison: p.comparisonNetSales,
  }));
  return (
    <div className={styles.overviewGrid}>
      <section
        className={`${styles.panel} ${styles.hero}`}
        aria-labelledby="dbac-net-sales"
      >
        <div className={styles.heroHeader}>
          <div>
            <h2 id="dbac-net-sales" className={styles.eyebrow}>
              Net sales
            </h2>
            <div className={styles.heroValue}>
              {formatMoney(data.current.netSales, data.currency)}
            </div>
            <div className={styles.heroChange}>
              <Delta
                value={data.current.netSales}
                previous={data.comparison?.netSales}
              />
              <span className={styles.muted}>
                vs {comparisonLabel.toLowerCase()}
              </span>
            </div>
          </div>
          <button className={styles.button} onClick={openOrders}>
            View orders
          </button>
        </div>
        <p className={styles.dateLabel}>
          {formatDate(filters.start)} – {formatDate(filters.end)}
        </p>
        <TrendChart
          key={salesQuery(filters).toString()}
          points={points}
          currency={data.currency}
          comparisonLabel={comparisonLabel}
          label={`Net sales compared with ${comparisonLabel.toLowerCase()}`}
        />
        <div className={styles.chartTableToggle}>
          <button
            className={styles.textButton}
            onClick={() => setTableOpen((open) => !open)}
            aria-expanded={tableOpen}
            aria-controls="dbac-trend-table"
          >
            {tableOpen ? "Hide table" : "Show table"}
          </button>
          <span className={styles.muted}>Times in {data.timezone}</span>
        </div>
        {tableOpen && (
          <div
            className={styles.tableScroll}
            id="dbac-trend-table"
            tabIndex={0}
            role="region"
            aria-label="Sales trend values"
          >
            <table>
              <thead>
                <tr>
                  <th>Period</th>
                  <th className={styles.numeric}>Net sales</th>
                  <th>{comparisonLabel} date</th>
                  <th className={styles.numeric}>{comparisonLabel}</th>
                  <th className={styles.numeric}>Change</th>
                </tr>
              </thead>
              <tbody>
                {data.series.map((point) => (
                  <tr key={point.date}>
                    <th scope="row">{formatDate(point.date)}</th>
                    <td className={styles.numeric}>
                      {formatMoney(point.netSales, data.currency)}
                    </td>
                    <td>
                      {point.comparisonDate
                        ? formatDate(point.comparisonDate)
                        : "—"}
                    </td>
                    <td className={styles.numeric}>
                      {formatMoney(point.comparisonNetSales, data.currency)}
                    </td>
                    <td className={styles.numeric}>
                      <Delta
                        value={point.netSales}
                        previous={point.comparisonNetSales}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <TotalsCards data={data} openOrders={openOrders} />
        <p className={styles.note}>
          Net sales reflects the captured current merchandise subtotal. Refunds
          are the lifetime refunded amounts for these orders.
        </p>
      </section>
      <aside className={styles.panel} aria-labelledby="dbac-order-types">
        <h2 id="dbac-order-types">Order types</h2>
        <p className={styles.note}>
          Shop = one-time purchases · Subscriptions = recurring orders.
        </p>
        {!data.capabilities.sourceFiltering && (
          <p className={styles.sourceUnavailable}>
            Order type is unavailable in the captured data. Totals include all
            captured sources.
          </p>
        )}
        {data.sources.map((source) => (
          <button
            key={source.source}
            className={styles.sourceRow}
            disabled={
              !data.capabilities.sourceFiltering ||
              (source.source !== "shop" && source.source !== "subscriptions")
            }
            aria-pressed={filters.source === source.source}
            onClick={() => {
              if (source.source === "shop" || source.source === "subscriptions")
                onSource(source.source);
            }}
          >
            <span>
              <i
                className={
                  source.source === "subscriptions"
                    ? styles.subscriptionDot
                    : styles.shopDot
                }
              />
              {source.label}
              <small>{formatQuantity(source.orders)} orders</small>
            </span>
            <span>
              {formatMoney(source.netSales, data.currency)}
              <small>
                {source.share == null
                  ? "Share unavailable"
                  : `${(source.share * 100).toFixed(1)}% of net sales`}
              </small>
            </span>
          </button>
        ))}
        {filters.source !== "all" && (
          <button className={styles.textButton} onClick={() => onSource("all")}>
            Show all order types
          </button>
        )}
      </aside>
      <section
        className={`${styles.panel} ${styles.sourceBreakdown}`}
        aria-labelledby="dbac-source-mix"
      >
        <div className={styles.sectionHeader}>
          <h2 id="dbac-source-mix">Order type breakdown</h2>
          <button className={styles.textButton} onClick={openOrders}>
            View orders ↗
          </button>
        </div>
        <div
          className={styles.tableScroll}
          tabIndex={0}
          role="region"
          aria-label="Order type breakdown"
        >
          <table>
            <thead>
              <tr>
                <th>Order type</th>
                <th className={styles.numeric}>Orders</th>
                <th className={styles.numeric}>Net sales</th>
                <th className={styles.numeric}>Share</th>
              </tr>
            </thead>
            <tbody>
              {data.sources.map((source) => (
                <tr key={source.source}>
                  <th scope="row">{source.label}</th>
                  <td className={styles.numeric}>
                    {formatQuantity(source.orders)}
                  </td>
                  <td className={styles.numeric}>
                    {formatMoney(source.netSales, data.currency)}
                  </td>
                  <td className={styles.numeric}>
                    {source.share == null
                      ? "—"
                      : `${(source.share * 100).toFixed(1)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className={styles.numeric}>
                  {formatQuantity(data.current.orders)}
                </td>
                <td className={styles.numeric}>
                  {formatMoney(data.current.netSales, data.currency)}
                </td>
                <td className={styles.numeric}>
                  {data.current.netSales != null && data.current.netSales > 0
                    ? "100%"
                    : "—"}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
    </div>
  );
}

function Items({
  data,
  filterKey,
}: {
  data: DbacSalesResponse;
  filterKey: string;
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
  const itemQuantity = selectedItem
    ? selectedItem.quantity
    : data.items.reduce((total, item) => total + item.quantity, 0);
  const itemComparisonQuantity = hasYear
    ? selectedItem
      ? selectedItem.comparisonQuantity
      : data.items.reduce(
          (total, item) => total + (item.comparisonQuantity ?? 0),
          0,
        )
    : null;
  const allItemNet =
    data.capabilities.itemNetSales &&
    data.items.every((item) => item.netSales != null)
      ? data.items.reduce((total, item) => total + (item.netSales ?? 0), 0)
      : null;
  const itemNet = selectedItem ? selectedItem.netSales : allItemNet;
  const itemComparisonNet =
    data.capabilities.itemNetSales && hasYear
      ? selectedItem
        ? selectedItem.comparisonNetSales
        : data.items.every((item) => item.comparisonNetSales != null)
          ? data.items.reduce(
              (total, item) => total + (item.comparisonNetSales ?? 0),
              0,
            )
          : null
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
      <section className={styles.panel}>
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
            <span>
              {selectedItem ? "Share of item net sales" : "Item variants"}
            </span>
            <strong>
              {selectedItem
                ? allItemNet != null && allItemNet > 0 && itemNet != null
                  ? `${((itemNet / allItemNet) * 100).toFixed(1)}%`
                  : "—"
                : formatQuantity(data.items.length)}
            </strong>
            <small className={styles.muted}>
              {selectedItem
                ? "Across all variants in this selection"
                : "All captured variants in this selection"}
            </small>
          </div>
        </div>
        {!hasYear && (
          <p className={styles.sourceUnavailable}>
            Same-period-last-year item data is unavailable. Current values
            remain visible.
          </p>
        )}
      </section>
      <section className={styles.panel} aria-labelledby="dbac-item-chart">
        <div className={styles.chartToolbar}>
          <div>
            <h2 id="dbac-item-chart">
              {selectedItem ? itemLabel(selectedItem) : "All items"}
            </h2>
            <p className={styles.note}>
              {selectedItem
                ? "Trend against the same period last year"
                : "Ranked by the selected metric · select an item to see its trend"}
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
              <option value="all">All items</option>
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
          Items always compare with last year, independently of the Overview
          comparison. Variants stay separate; monetary values are not inferred
          when missing.
        </p>
        <div className={styles.tableToggle}>
          <button
            className={styles.textButton}
            aria-expanded={tableOpen}
            aria-controls="dbac-items-table"
            onClick={() => setTableOpen((open) => !open)}
          >
            {tableOpen ? "Hide items table ▴" : "Show items table ▾"}
          </button>
          <span className={styles.muted}>
            {formatQuantity(data.items.length)} variants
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
  const [paymentOpen, setPaymentOpen] = useState(false);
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
            e instanceof Error ? e.message : "Unable to load DBAC sales.",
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
  return (
    <div className={styles.dashboard}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span aria-hidden="true">D</span>
          <div>
            DUNN BROTHERS<h1>DBAC sales</h1>
          </div>
        </div>
        <nav className={styles.tabs} role="tablist" aria-label="DBAC dashboard">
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
              Payment{" "}
              <strong>
                {filters.payments.length === PAYMENT_OPTIONS.length
                  ? "All"
                  : filters.payments.length === 0
                    ? "None"
                    : `${filters.payments.length} statuses`}
              </strong>{" "}
              ▾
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
      </header>
      <div className={styles.toolbar}>
        <DateControls
          preset={preset}
          setPreset={setPreset}
          filters={filters}
          setFilters={setFilters}
          firstOrderDate={data?.coverage.firstOrderDate}
        />
        <button
          className={styles.textButton}
          disabled={loading}
          onClick={() => setRefresh((n) => n + 1)}
        >
          Refresh ↻
        </button>
      </div>
      {!validRange && (
        <p className={styles.error} role="alert">
          Choose valid start and end dates; the start must be on or before the
          end.
        </p>
      )}
      {current && (
        <div className={styles.coverage}>
          <span>
            {current.updatedAt
              ? `Updated ${new Intl.DateTimeFormat("en-US", { timeZone: current.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(current.updatedAt))}`
              : "Update time unavailable"}
          </span>
          <span>
            {current.currency ?? "Currency unavailable"} · {current.timezone}
          </span>
          {current.coverage.firstOrderDate &&
            current.coverage.lastOrderDate && (
              <span>
                Captured order dates:{" "}
                {formatDate(current.coverage.firstOrderDate)} –{" "}
                {formatDate(current.coverage.lastOrderDate)}
              </span>
            )}
        </div>
      )}
      {visibleWarnings.length ? (
        <div className={styles.warnings} role="status">
          {visibleWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}
      {metricNotes.length > 0 && (
        <details className={styles.metricNotes}>
          <summary>About these figures</summary>
          {metricNotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </details>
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
          <div className={`${styles.panel} ${styles.loading}`} role="status">
            <div className={styles.skeleton} />
            <div className={styles.skeleton} />
            <p>Loading DBAC sales…</p>
          </div>
        )}
        {validRange && error && (
          <div className={`${styles.panel} ${styles.error}`} role="alert">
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
            {current.current.orders === 0 && (
              <p className={styles.empty} role="status">
                No orders match this date range and payment selection.
              </p>
            )}
            {tab === "overview" ? (
              <Overview
                data={current}
                filters={filters}
                onSource={selectSource}
                openOrders={() => setOrdersOpen(true)}
              />
            ) : (
              <Items data={current} filterKey={filterKey} />
            )}
          </>
        )}
      </div>
      {ordersOpen && current && (
        <OrdersDrawer
          filters={filters}
          shopDomain={current.shopDomain}
          onClose={() => setOrdersOpen(false)}
        />
      )}
    </div>
  );
}
