import { useMemo, useState, type ReactNode } from "react";
import { TrendChart, type ChartPoint } from "./Charts";
import { Delta, HeroAmount, SalesChange } from "./MetricChange";
import { downloadCsv } from "./exports";
import {
  financialBreakdownRows,
  financialCoverageNotice,
} from "./financialPresentation";
import type {
  DbacFilters,
  DbacSalesResponse,
  DbacSource,
  DbacSourceSummary,
  DbacTotals,
} from "./types";
import {
  formatDate,
  formatMoney,
  formatQuantity,
  percentChange,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

const columns = [
  { key: "label", label: "Order type" },
  { key: "orders", label: "Orders" },
  { key: "grossSales", label: "Gross" },
  { key: "discounts", label: "Discounts" },
  { key: "refunds", label: "Sales reversals" },
  { key: "netSales", label: "Net" },
  { key: "aov", label: "AOV" },
  { key: "share", label: "% of net" },
  { key: "change", label: "Change" },
] as const;
type SortKey = (typeof columns)[number]["key"];

function sourceColor(source: string) {
  return source === "shop"
    ? "var(--dbac-accent)"
    : source === "subscriptions"
      ? "#5ac8fa"
      : "#71849a";
}
function sourceDescription(source: string) {
  return source === "shop"
    ? "One-time purchases"
    : source === "subscriptions"
      ? "Recurring purchases"
      : source === "unavailable"
        ? "Order type not yet identified"
        : "Other captured sources";
}
function Sparkline({ source }: { source: DbacSourceSummary }) {
  const values = source.series.map((point) => point.netSales);
  const known = values.filter((value): value is number => value != null);
  if (!known.length)
    return <span className={styles.sourceSpark} aria-hidden="true" />;
  const min = Math.min(...known),
    max = Math.max(...known),
    span = max - min || 1;
  let connected = false;
  const d = values
    .map((value, index) => {
      if (value == null) {
        connected = false;
        return "";
      }
      const command = connected ? "L" : "M";
      connected = true;
      return `${command}${((index / Math.max(1, values.length - 1)) * 44).toFixed(1)},${(25 - ((value - min) / span) * 22).toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg className={styles.sourceSpark} viewBox="0 0 44 28" aria-hidden="true">
      <path d={d} fill="none" stroke="var(--dbac-accent)" strokeWidth="1.2" />
    </svg>
  );
}

export function Overview({
  data,
  filters,
  onSource,
  openOrders,
  dateControls,
  notice,
}: {
  data: DbacSalesResponse;
  filters: DbacFilters;
  onSource: (value: DbacSource) => void;
  openOrders: (source?: DbacSource) => void;
  dateControls: ReactNode;
  notice: ReactNode;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const [sort, setSort] = useState<SortKey>("netSales");
  const [descending, setDescending] = useState(true);
  const [inspection, setInspection] = useState<ChartPoint | null>(null);
  const events = data.financialBasis === "sales_events";
  const coverageNotice = financialCoverageNotice(data);
  const sourceColumns = columns.map((column) => ({
    ...column,
    label: column.key === "refunds" && !events ? "Refunds" : column.label,
  }));
  const comparisonLabel =
    filters.comparison === "yoy" ? "Same period last year" : "Prior period";
  const points = useMemo(
    () =>
      data.series.map((p) => ({
        date: p.date,
        comparisonDate: p.comparisonDate,
        value: p.netSales,
        comparison: p.comparisonNetSales,
      })),
    [data.series],
  );
  const metrics: {
    key: keyof DbacTotals;
    label: string;
    inverse?: boolean;
    money?: boolean;
    description: string;
  }[] = [
    {
      key: "orders",
      label: "Orders",
      description: events
        ? "Orders placed in the selected period, including cancelled orders; earlier orders with period activity do not increase this count."
        : "Orders placed in the selected period.",
    },
    {
      key: "aov",
      label: "AOV",
      money: true,
      description: events
        ? "Initial order merchandise value after discounts, before later changes or reversals, divided by orders placed."
        : "Average order value: net merchandise sales divided by orders.",
    },
    {
      key: "discounts",
      label: "Discounts",
      money: true,
      inverse: true,
      description: events
        ? "Merchandise discounts recorded during the selected dates."
        : "Captured discounts on these orders.",
    },
    {
      key: "refunds",
      label: events ? "Sales reversals" : "Refunds",
      money: true,
      inverse: true,
      description: events
        ? "Merchandise returns and adjustments recorded in this period. Already included in net sales; shipping and tax reversals are separate."
        : "Lifetime captured refunds on orders placed in this period; may include shipping and tax.",
    },
  ];
  const sortValue = (row: DbacSourceSummary, key: SortKey) =>
    key === "change"
      ? percentChange(row.netSales, row.comparisonNetSales)
      : row[key];
  const sources = [...data.sources].sort((a, b) => {
    const av = sortValue(a, sort),
      bv = sortValue(b, sort);
    if (av == null) return bv == null ? 0 : 1;
    if (bv == null) return -1;
    return (
      (typeof av === "string" && typeof bv === "string"
        ? av.localeCompare(bv)
        : Number(av) - Number(bv)) * (descending ? -1 : 1)
    );
  });
  const share = (value: number | null) =>
    value == null ? "—" : `${(value * 100).toFixed(1)}%`;
  const sourceOrders = (source: DbacSourceSummary) =>
    openOrders(
      source.source === "shop" || source.source === "subscriptions"
        ? source.source
        : undefined,
    );
  return (
    <div className={styles.overviewGrid}>
      <section
        className={`${styles.section} ${styles.hero}`}
        aria-labelledby="dbac-net-sales"
      >
        <h2 id="dbac-net-sales" className={styles.eyebrow}>
          {filters.source === "all"
            ? "Net sales"
            : `${filters.source === "shop" ? "Shop" : "Subscriptions"} · Net sales`}
        </h2>
        <HeroAmount
          value={inspection ? inspection.value : data.current.netSales}
          currency={data.currency}
        />
        <div className={styles.heroChange}>
          <SalesChange
            value={inspection ? inspection.value : data.current.netSales}
            previous={
              inspection ? inspection.comparison : data.comparison?.netSales
            }
            currency={data.currency}
          />
          <span className={styles.muted}>
            vs.{" "}
            {inspection
              ? `matching dates, ${comparisonLabel.toLowerCase()}`
              : comparisonLabel.toLowerCase()}
          </span>
        </div>
        <p className={styles.dateLabel}>
          {inspection
            ? formatDate(inspection.date)
            : `${formatDate(filters.start)} – ${formatDate(filters.end)}`}{" "}
          · CT
        </p>
        {events && (
          <p className={styles.note}>
            Sales recorded in these dates · orders placed in these dates
          </p>
        )}
        {coverageNotice && (
          <p className={styles.financialCoverage} role="status">
            {coverageNotice}
          </p>
        )}
        {notice}
        <TrendChart
          key={`${filters.start}:${filters.end}:${filters.comparison}:${filters.source}:${filters.payments.join(",")}`}
          variant="overview"
          onInspect={setInspection}
          direction={
            data.current.netSales == null ||
            data.comparison?.netSales == null ||
            data.current.netSales === data.comparison.netSales
              ? "flat"
              : data.current.netSales > data.comparison.netSales
                ? "up"
                : "down"
          }
          points={points}
          currency={data.currency}
          comparisonLabel={comparisonLabel}
          label={`Net sales compared with ${comparisonLabel.toLowerCase()}`}
          emptyMessage={
            coverageNotice && data.current.netSales == null
              ? "Financial history is incomplete for these dates."
              : undefined
          }
        />
        <div className={styles.chartTableToggle}>
          {dateControls}
          <button
            className={styles.textButton}
            onClick={() => setTableOpen((open) => !open)}
            aria-expanded={tableOpen}
            aria-controls="dbac-trend-table"
          >
            {tableOpen ? "Hide table" : "Show as table"}
          </button>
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
                  <th>Period (CT)</th>
                  <th className={styles.numeric}>Net sales</th>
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
                    <td
                      className={styles.numeric}
                      title={point.comparisonDate ?? undefined}
                    >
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
        <div className={styles.metrics}>
          {metrics.map(({ key, label, money, inverse, description }) => (
            <button
              key={key}
              className={styles.metric}
              title={description}
              onClick={() => openOrders()}
            >
              <span>{label}</span>
              <strong>
                {money
                  ? formatMoney(
                      data.current[key],
                      data.currency,
                      false,
                      key === "aov" ? 2 : 0,
                    )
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
        {events && (
          <details className={styles.financialBreakdown}>
            <summary>Sales breakdown</summary>
            <dl>
              {financialBreakdownRows(data.current).map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{formatMoney(value, data.currency)}</dd>
                </div>
              ))}
            </dl>
            <p className={styles.note}>
              Discounts and sales reversals are deductions. Net sales already
              includes both; total sales adds shipping, taxes and any other
              captured charges.
            </p>
          </details>
        )}
      </section>
      <aside
        className={`${styles.section} ${styles.sourceRail}`}
        aria-labelledby="dbac-order-types"
      >
        <div className={styles.railHeading}>
          <h2 id="dbac-order-types">Order types</h2>
          {filters.source !== "all" && (
            <button
              className={styles.textButton}
              onClick={() => onSource("all")}
            >
              Show all
            </button>
          )}
        </div>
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
            <span className={styles.sourceName}>
              {source.label}
              <small>{formatQuantity(source.orders)} orders</small>
            </span>
            <Sparkline source={source} />
            <span className={styles.sourceValue}>
              <span className={styles.sourceValueFull}>
                {formatMoney(source.netSales, data.currency, false, 0)}
              </span>
              <span className={styles.sourceValueCompact}>
                {source.netSales == null || !data.currency
                  ? "—"
                  : new Intl.NumberFormat("en-US", {
                      style: "currency",
                      currency: data.currency,
                      notation: "compact",
                      minimumFractionDigits: source.netSales >= 10000 ? 1 : 0,
                      maximumFractionDigits: source.netSales >= 10000 ? 1 : 0,
                    }).format(source.netSales)}
              </span>
            </span>
            <span className={styles.changeBadge}>
              <Delta
                value={source.netSales}
                previous={source.comparisonNetSales}
              />
            </span>
          </button>
        ))}
        {!data.capabilities.sourceFiltering && (
          <p className={styles.note}>
            Shop and Subscriptions will appear when source labels are available.
          </p>
        )}
      </aside>
      <section
        className={`${styles.section} ${styles.sourceBreakdown}`}
        aria-labelledby="dbac-source-mix"
      >
        <div className={styles.sectionHeader}>
          <h2 id="dbac-source-mix">Sales mix</h2>
          <span className={styles.muted}>
            Share of net sales · change in points
          </span>
        </div>
        <p className={styles.note}>
          {data.capabilities.sourceFiltering
            ? events
              ? "Net sales by source · includes orders created from drafts"
              : "Orders by source · includes orders created from drafts"
            : "Source labels unavailable · orders remain included in All"}
        </p>
        <div
          className={styles.mixBar}
          role="img"
          aria-label={data.sources
            .map((source) => `${source.label}: ${share(source.share)}`)
            .join(", ")}
        >
          {data.sources.map((source) => (
            <div
              key={source.source}
              style={{
                flex: Math.max(0, source.share ?? 0),
                background: sourceColor(source.source),
              }}
            />
          ))}
        </div>
        <div className={styles.mixLegend}>
          {data.sources.map((source) => {
            const points =
              source.share != null && source.comparisonShare != null
                ? (source.share - source.comparisonShare) * 100
                : null;
            return (
              <div key={source.source}>
                <span>
                  <i style={{ background: sourceColor(source.source) }} />
                  {source.label}
                </span>
                <div>
                  <strong>{share(source.share)}</strong>
                  <small
                    className={
                      points == null || points === 0
                        ? styles.muted
                        : points > 0
                          ? styles.positive
                          : styles.negative
                    }
                  >
                    {points == null
                      ? "—"
                      : `${points > 0 ? "▲" : points < 0 ? "▼" : "—"} ${Math.abs(points).toFixed(1)} pt`}
                  </small>
                </div>
              </div>
            );
          })}
        </div>
        {data.sources.some(
          (source) => source.source === "unavailable" && source.orders > 0,
        ) && (
          <p className={styles.sourceExplanation}>
            <strong>Source unavailable:</strong> These orders have missing or
            outdated source labels. They count toward All, but cannot be
            assigned confidently to Shop or Subscriptions.
          </p>
        )}
        <div className={`${styles.sectionHeader} ${styles.breakdownHeading}`}>
          <h2>By order type</h2>
          <div className={styles.tableActions}>
            <button className={styles.textButton} onClick={() => openOrders()}>
              View orders
            </button>
            <button
              className={styles.textButton}
              onClick={() =>
                downloadCsv(
                  `shopify-order-types-${filters.start}-${filters.end}.csv`,
                  [
                    sourceColumns.map((column) => column.label),
                    ...sources.map((source) =>
                      sourceColumns.map((column) =>
                        column.key === "share"
                          ? share(source.share)
                          : sortValue(source, column.key),
                      ),
                    ),
                    [
                      "Total",
                      data.current.orders,
                      data.current.grossSales,
                      data.current.discounts,
                      data.current.refunds,
                      data.current.netSales,
                      data.current.aov,
                      data.current.netSales != null && data.current.netSales > 0
                        ? "100%"
                        : "",
                      percentChange(
                        data.current.netSales,
                        data.comparison?.netSales,
                      ),
                    ],
                  ],
                )
              }
            >
              Export CSV
            </button>
          </div>
        </div>
        <div
          className={styles.tableScroll}
          tabIndex={0}
          role="region"
          aria-label="Sales by order type"
        >
          <table className={styles.sourceTable}>
            <thead>
              <tr>
                {sourceColumns.map((column) => (
                  <th
                    key={column.key}
                    className={
                      column.key === "label" ? undefined : styles.numeric
                    }
                    aria-sort={
                      sort === column.key
                        ? descending
                          ? "descending"
                          : "ascending"
                        : "none"
                    }
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => {
                        if (sort === column.key)
                          setDescending((value) => !value);
                        else {
                          setSort(column.key);
                          setDescending(column.key !== "label");
                        }
                      }}
                    >
                      {column.label}
                      {sort === column.key ? (descending ? " ↓" : " ↑") : ""}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sources.map((source) => (
                <tr key={source.source}>
                  <th scope="row">
                    <button
                      className={styles.sourceLink}
                      onClick={() => sourceOrders(source)}
                    >
                      <i style={{ background: sourceColor(source.source) }} />
                      <span>
                        {source.label}
                        <small>{sourceDescription(source.source)}</small>
                      </span>
                    </button>
                  </th>
                  <td className={styles.numeric}>
                    {formatQuantity(source.orders)}
                  </td>
                  {(
                    [
                      "grossSales",
                      "discounts",
                      "refunds",
                      "netSales",
                      "aov",
                    ] as const
                  ).map((key) => (
                    <td key={key} className={styles.numeric}>
                      <button
                        className={styles.valueLink}
                        onClick={() => sourceOrders(source)}
                      >
                        {formatMoney(
                          source[key],
                          data.currency,
                          false,
                          key === "aov" ? 2 : 0,
                        )}
                      </button>
                    </td>
                  ))}
                  <td className={styles.numeric}>{share(source.share)}</td>
                  <td className={styles.numeric}>
                    <Delta
                      value={source.netSales}
                      previous={source.comparisonNetSales}
                    />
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
                {(
                  [
                    "grossSales",
                    "discounts",
                    "refunds",
                    "netSales",
                    "aov",
                  ] as const
                ).map((key) => (
                  <td key={key} className={styles.numeric}>
                    {formatMoney(
                      data.current[key],
                      data.currency,
                      false,
                      key === "aov" ? 2 : 0,
                    )}
                  </td>
                ))}
                <td className={styles.numeric}>
                  {data.current.netSales != null && data.current.netSales > 0
                    ? "100%"
                    : "—"}
                </td>
                <td className={styles.numeric}>
                  <Delta
                    value={data.current.netSales}
                    previous={data.comparison?.netSales}
                  />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className={styles.note}>
          {events
            ? "Net sales includes merchandise discounts, returns and adjustments recorded in the selected period. Sales reversals are shown separately and are already included in net sales."
            : "Net sales already includes captured merchandise adjustments. Lifetime refunds are shown separately."}
        </p>
        <p className={styles.note}>
          {data.currency ?? "Currency unavailable"} · times in Central Time (CT)
        </p>
      </section>
    </div>
  );
}
