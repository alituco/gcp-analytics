import { useMemo, useState, type ReactNode } from "react";
import { TrendChart, type ChartPoint } from "./Charts";
import { Delta, HeroAmount, SalesChange } from "./MetricChange";
import { downloadCsv } from "./exports";
import { displaySales, salesLabel } from "./freightPresentation";
import { channelPresentation, type BreakdownRow } from "./channelPresentation";
import {
  financialBreakdownRows,
  financialCoverageNotice,
} from "./financialPresentation";
import type {
  BusinessChannel,
  DbacFilters,
  DbacSalesResponse,
  DbacSource,
  DbacTotals,
} from "./types";
import {
  formatDate,
  formatMoney,
  formatQuantity,
  percentChange,
  SOURCE_LABELS,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

const columns = [
  { key: "label", label: "Order type" },
  { key: "orders", label: "Orders" },
  { key: "grossSales", label: "Gross" },
  { key: "discounts", label: "Discounts" },
  { key: "refunds", label: "Sales reversals" },
  { key: "sales", label: "Net" },
  { key: "aov", label: "AOV" },
  { key: "share", label: "% of net" },
  { key: "change", label: "Change" },
] as const;
type SortKey = (typeof columns)[number]["key"];

function Sparkline({ source }: { source: BreakdownRow }) {
  const values = source.series.map((point) => point.sales);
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
      return `${command}${((index / Math.max(1, values.length - 1)) * 56).toFixed(1)},${(25 - ((value - min) / span) * 22).toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg className={styles.sourceSpark} viewBox="0 0 56 28" aria-hidden="true">
      <path
        d={d}
        fill="none"
        stroke={
          source.comparisonSales == null || source.sales == null
            ? "var(--dbac-muted)"
            : source.sales < source.comparisonSales
              ? "var(--danger, #ff5252)"
              : "var(--dbac-accent)"
        }
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function Overview({
  data,
  filters,
  onSource,
  openOrders,
  onChannel,
  openChannelOrders,
  onReview,
  dateControls,
  includeFreight,
  onFreightChange,
  invoiceMode,
  onInvoiceChange,
}: {
  data: DbacSalesResponse;
  filters: DbacFilters;
  onSource: (value: DbacSource) => void;
  openOrders: (source?: DbacSource) => void;
  onChannel: (value: "all" | BusinessChannel) => void;
  openChannelOrders: (channel?: BusinessChannel) => void;
  onReview: () => void;
  dateControls: ReactNode;
  includeFreight: boolean;
  invoiceMode: boolean;
  onInvoiceChange: (value: boolean) => void;
  onFreightChange: (value: boolean) => void;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const [sort, setSort] = useState<SortKey>("sales");
  const [descending, setDescending] = useState(true);
  const [inspection, setInspection] = useState<ChartPoint | null>(null);
  const events = data.financialBasis === "sales_events";
  const coverageNotice = financialCoverageNotice(data);
  const presentation = channelPresentation(
    data,
    filters,
    includeFreight,
    invoiceMode,
  );
  const metricLabel = salesLabel(includeFreight, invoiceMode);
  const currentSales = displaySales(data.current, includeFreight, invoiceMode);
  const comparisonSales = displaySales(
    data.comparison,
    includeFreight,
    invoiceMode,
  );
  const missingInvoices = data.current.missingInvoiceOrders ?? 0;
  const missingFreight = data.current.missingFreightOrders ?? 0;
  const invoiceNotice = !invoiceMode
    ? null
    : missingInvoices
      ? `${missingInvoices} FH Roasted order${missingInvoices === 1 ? " needs" : "s need"} an invoice merchandise amount.`
      : includeFreight && missingFreight
        ? `Freight needs review for ${missingFreight} FH Roasted order${missingFreight === 1 ? "" : "s"}. Turn off Include freight to see merchandise values.`
        : data.comparison &&
            (data.comparison.missingInvoiceOrders ||
              (includeFreight && data.comparison.missingFreightOrders))
          ? "Invoice comparison unavailable until missing invoice details are reviewed."
          : null;
  const sourceColumns = columns.map((column) => ({
    ...column,
    label:
      column.key === "label" && presentation.channels
        ? "Channel"
        : column.key === "refunds" && !events
          ? "Refunds"
          : column.key === "sales"
            ? includeFreight
              ? metricLabel
              : invoiceMode
                ? "Invoice value"
                : "Net"
            : column.key === "share"
              ? includeFreight || invoiceMode
                ? "% of sales"
                : "% of net"
              : invoiceMode && column.key === "discounts"
                ? "Shopify discounts"
                : invoiceMode && column.key === "aov"
                  ? "Shopify AOV"
                  : column.label,
  }));
  const comparisonLabel = filters.fiscalPeriod
    ? filters.comparison === "yoy"
      ? "Same fiscal period last year"
      : "Previous fiscal period"
    : filters.comparison === "yoy"
      ? "Same period last year"
      : "Prior period";
  const points = useMemo(
    () =>
      data.series.map((p) => ({
        date: p.date,
        comparisonDate: p.comparisonDate,
        value: displaySales(p, includeFreight, invoiceMode),
        comparison: displaySales(p, includeFreight, invoiceMode, true),
      })),
    [data.series, includeFreight, invoiceMode],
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
      label: invoiceMode ? "Shopify AOV" : "AOV",
      money: true,
      description: events
        ? "Initial order merchandise value after discounts, before later changes or reversals, divided by orders placed."
        : "Average order value: net merchandise sales divided by orders.",
    },
    {
      key: "discounts",
      label: invoiceMode ? "Shopify discounts" : "Discounts",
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
  const sortValue = (row: BreakdownRow, key: SortKey) =>
    key === "change" ? percentChange(row.sales, row.comparisonSales) : row[key];
  const sources = [...presentation.breakdown].sort((a, b) => {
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
  const sourceOrders = (source: BreakdownRow) => {
    if (source.channel) openChannelOrders(source.channel);
    else if (source.filterable && source.source)
      openOrders(source.source as Exclude<DbacSource, "all">);
  };
  const openScopeOrders = () =>
    presentation.channels ? openChannelOrders() : openOrders();
  return (
    <div className={styles.overviewGrid}>
      <section
        className={`${styles.section} ${styles.hero}`}
        aria-labelledby="dbac-net-sales"
      >
        <div className={styles.heroHeading}>
          <h2 id="dbac-net-sales" className={styles.eyebrow}>
            {presentation.selectedLabel
              ? `${presentation.selectedLabel} · ${metricLabel}`
              : filters.source === "all"
                ? metricLabel
                : `${SOURCE_LABELS[filters.source]} · ${metricLabel}`}
          </h2>
          <div className={styles.heroActions}>
            <button
              type="button"
              className={styles.freightToggle}
              aria-pressed={invoiceMode}
              disabled={!data.capabilities.invoiceValues}
              title="FH Roasted fully discounted merchandise uses its recoverable original value. Reviewed workbook exclusions apply only in this mode. Ordinary discounts and other channels keep Shopify net sales. Item sales and AOV remain Shopify-based."
              onClick={() => {
                setInspection(null);
                onInvoiceChange(!invoiceMode);
              }}
            >
              <span aria-hidden="true" className={styles.freightCheck}>
                {invoiceMode ? "✓" : ""}
              </span>
              Invoice values
            </button>
            <button
              type="button"
              className={styles.freightToggle}
              aria-pressed={includeFreight}
              title={
                invoiceMode
                  ? "Uses recorded invoice freight for FH Roasted where available; missing freight requires review. Other channels retain net Shopify shipping. Excludes taxes."
                  : "Adds shipping charges after shipping reversals. Excludes taxes. Item sales and AOV remain merchandise-only."
              }
              onClick={() => {
                setInspection(null);
                onFreightChange(!includeFreight);
              }}
            >
              <span aria-hidden="true" className={styles.freightCheck}>
                {includeFreight ? "✓" : ""}
              </span>
              Include freight
            </button>
          </div>
        </div>
        <HeroAmount
          value={inspection ? inspection.value : currentSales}
          currency={data.currency}
        />
        <div className={styles.heroChange}>
          <SalesChange
            value={inspection ? inspection.value : currentSales}
            previous={inspection ? inspection.comparison : comparisonSales}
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
          {!inspection && filters.fiscalPeriod && data.comparisonPeriod && (
            <span title={comparisonLabel}>
              {" "}
              · vs. {formatDate(data.comparisonPeriod.start)} –{" "}
              {formatDate(data.comparisonPeriod.end)}
            </span>
          )}
        </p>
        {coverageNotice && (
          <p className={styles.financialCoverage} role="status">
            {coverageNotice}
          </p>
        )}
        {invoiceNotice && (
          <p className={styles.financialCoverage} role="status">
            {invoiceNotice}{" "}
            {(missingInvoices > 0 ||
              (includeFreight && missingFreight > 0)) && (
              <button className={styles.textButton} onClick={openScopeOrders}>
                View orders
              </button>
            )}
          </p>
        )}
        <TrendChart
          key={`${filters.start}:${filters.end}:${filters.comparison}:${filters.source}:${filters.businessChannel ?? "all"}:${filters.payments.join(",")}:${includeFreight}:${invoiceMode}`}
          variant="overview"
          onInspect={setInspection}
          direction={
            currentSales == null ||
            comparisonSales == null ||
            currentSales === comparisonSales
              ? "flat"
              : currentSales > comparisonSales
                ? "up"
                : "down"
          }
          points={points}
          currency={data.currency}
          comparisonLabel={comparisonLabel}
          label={`${metricLabel} compared with ${comparisonLabel.toLowerCase()}`}
          emptyMessage={
            coverageNotice && currentSales == null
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
                  <th className={styles.numeric}>{metricLabel}</th>
                  <th className={styles.numeric}>{comparisonLabel}</th>
                  <th className={styles.numeric}>Change</th>
                </tr>
              </thead>
              <tbody>
                {points.map((point) => (
                  <tr key={point.date}>
                    <th scope="row">{formatDate(point.date)}</th>
                    <td className={styles.numeric}>
                      {formatMoney(point.value, data.currency)}
                    </td>
                    <td
                      className={styles.numeric}
                      title={point.comparisonDate ?? undefined}
                    >
                      {formatMoney(point.comparison, data.currency)}
                    </td>
                    <td className={styles.numeric}>
                      <Delta value={point.value} previous={point.comparison} />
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
              onClick={openScopeOrders}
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
            <summary>
              {invoiceMode ? "Invoice breakdown" : "Sales breakdown"}
            </summary>
            <dl>
              {(invoiceMode
                ? [
                    {
                      label: "Shopify net sales",
                      value: data.current.netSales,
                    },
                    {
                      label: "Recovered FH discounts",
                      value: data.current.invoiceAdjustment ?? null,
                    },
                    {
                      label: "Invoice merchandise",
                      value: data.current.invoiceSales ?? null,
                    },
                    ...(includeFreight
                      ? [
                          {
                            label: "Recorded freight",
                            value: data.current.invoiceFreight ?? null,
                          },
                          { label: metricLabel, value: currentSales },
                        ]
                      : []),
                  ]
                : financialBreakdownRows(data.current)
              ).map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{formatMoney(value, data.currency)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </section>
      <aside
        className={`${styles.section} ${styles.sourceRail}`}
        aria-labelledby="dbac-order-types"
      >
        <div className={styles.railHeading}>
          <h2 id="dbac-order-types">
            {presentation.channels ? "Channels" : "Order types"}
          </h2>
          {presentation.filtered && (
            <button
              className={styles.textButton}
              onClick={() =>
                presentation.channels ? onChannel("all") : onSource("all")
              }
            >
              Show all
            </button>
          )}
        </div>
        {presentation.rail.map((source) => (
          <button
            key={source.id}
            className={styles.sourceRow}
            data-channel={source.channel}
            disabled={
              !source.filterable ||
              (!presentation.channels && !data.capabilities.sourceFiltering)
            }
            aria-pressed={source.selected}
            onClick={() => {
              if (source.channel)
                onChannel(source.selected ? "all" : source.channel);
              else if (source.filterable && source.source)
                onSource(source.source as Exclude<DbacSource, "all">);
            }}
          >
            <span className={styles.sourceName}>
              {source.label}
              <small>{formatQuantity(source.orders)} orders</small>
            </span>
            <Sparkline source={source} />
            <span className={styles.sourceValue}>
              <span className={styles.sourceValueFull}>
                {formatMoney(source.sales, data.currency, false, 0)}
              </span>
              <span className={styles.sourceValueCompact}>
                {source.sales == null || !data.currency
                  ? "—"
                  : new Intl.NumberFormat("en-US", {
                      style: "currency",
                      currency: data.currency,
                      notation: "compact",
                      minimumFractionDigits: source.sales >= 10000 ? 1 : 0,
                      maximumFractionDigits: source.sales >= 10000 ? 1 : 0,
                    }).format(source.sales)}
              </span>
            </span>
            <span className={styles.changeBadge}>
              <Delta value={source.sales} previous={source.comparisonSales} />
            </span>
          </button>
        ))}
      </aside>
      <section
        className={`${styles.section} ${styles.sourceBreakdown}`}
        aria-labelledby="dbac-source-mix"
      >
        <div className={styles.sectionHeader}>
          <h2 id="dbac-source-mix">
            {presentation.channels ? "Channel mix" : "Sales mix"}
          </h2>
          <span className={styles.muted}>
            Share of {metricLabel.toLowerCase()} · change in points
          </span>
        </div>
        <div
          className={styles.mixBar}
          role="img"
          aria-label={presentation.breakdown
            .map((source) => `${source.label}: ${share(source.share)}`)
            .join(", ")}
        >
          {presentation.breakdown.map((source) => (
            <div
              key={source.id}
              style={{
                flex: Math.max(0, source.share ?? 0),
                background: source.color,
                opacity:
                  presentation.channels &&
                  presentation.filtered &&
                  !source.selected
                    ? 0.35
                    : 1,
              }}
            />
          ))}
        </div>
        <div className={styles.mixLegend}>
          {presentation.breakdown.map((source) => {
            const points =
              source.share != null && source.comparisonShare != null
                ? (source.share - source.comparisonShare) * 100
                : null;
            return (
              <div
                key={source.id}
                style={{
                  opacity:
                    presentation.channels &&
                    presentation.filtered &&
                    !source.selected
                      ? 0.35
                      : 1,
                }}
              >
                <span>
                  <i style={{ background: source.color }} />
                  {source.label}
                </span>
                <div>
                  <strong>{share(source.share)}</strong>
                  <small
                    style={
                      source.channel === "unclassified" &&
                      points != null &&
                      points > 0
                        ? { color: source.color }
                        : undefined
                    }
                    className={
                      points == null || points === 0
                        ? styles.muted
                        : source.channel === "unclassified" || points > 0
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
        {!presentation.channels &&
          data.sources.some(
            (source) => source.source === "unavailable" && source.orders > 0,
          ) && (
            <p className={styles.sourceExplanation}>
              Orders without source labels remain included in All.
            </p>
          )}
        <div className={`${styles.sectionHeader} ${styles.breakdownHeading}`}>
          <h2>{presentation.channels ? "By channel" : "By order type"}</h2>
          <div className={styles.tableActions}>
            <button className={styles.textButton} onClick={openScopeOrders}>
              View orders
            </button>
            <button
              className={styles.textButton}
              onClick={() =>
                downloadCsv(
                  `shopify-${presentation.channels ? "channels-all" : `order-types-${filters.businessChannel ?? "all"}`}-${filters.start}-${filters.end}-${filters.dateBasis ?? "sales"}-dates${includeFreight ? "-including-freight" : ""}${invoiceMode ? "-invoice-values" : ""}.csv`,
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
                      presentation.totals.orders,
                      presentation.totals.grossSales,
                      presentation.totals.discounts,
                      presentation.totals.refunds,
                      presentation.sales,
                      presentation.totals.aov,
                      presentation.sales != null && presentation.sales > 0
                        ? "100%"
                        : "",
                      percentChange(
                        presentation.sales,
                        presentation.comparisonSales,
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
          aria-label={
            presentation.channels ? "Sales by channel" : "Sales by order type"
          }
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
                <tr
                  key={source.id}
                  data-channel={source.channel}
                  data-filterable={source.filterable}
                  style={
                    source.selected
                      ? { background: "var(--dbac-panel)" }
                      : undefined
                  }
                  onClick={() => {
                    if (source.filterable) sourceOrders(source);
                  }}
                >
                  <th scope="row">
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 8 }}
                    >
                      <button
                        disabled={!source.filterable}
                        className={styles.sourceLink}
                        onClick={(event) => {
                          event.stopPropagation();
                          sourceOrders(source);
                        }}
                      >
                        <i style={{ background: source.color }} />
                        <span>
                          {source.label}
                          {source.description && (
                            <small>{source.description}</small>
                          )}
                        </span>
                      </button>
                      {source.channel === "unclassified" && (
                        <button
                          className={styles.textButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            onReview();
                          }}
                          style={{
                            color: "#ffb020",
                            fontSize: 11,
                            whiteSpace: "nowrap",
                            textDecoration: "underline",
                            textUnderlineOffset: 3,
                          }}
                        >
                          Fix mapping
                        </button>
                      )}
                    </div>
                  </th>
                  <td className={styles.numeric}>
                    {formatQuantity(source.orders)}
                  </td>
                  {(
                    [
                      "grossSales",
                      "discounts",
                      "refunds",
                      "sales",
                      "aov",
                    ] as const
                  ).map((key) => (
                    <td key={key} className={styles.numeric}>
                      <button
                        disabled={!source.filterable}
                        className={styles.valueLink}
                        onClick={(event) => {
                          event.stopPropagation();
                          sourceOrders(source);
                        }}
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
                      value={source.sales}
                      previous={source.comparisonSales}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className={styles.numeric}>
                  {formatQuantity(presentation.totals.orders)}
                </td>
                {(
                  [
                    "grossSales",
                    "discounts",
                    "refunds",
                    "sales",
                    "aov",
                  ] as const
                ).map((key) => (
                  <td key={key} className={styles.numeric}>
                    {formatMoney(
                      key === "sales"
                        ? presentation.sales
                        : presentation.totals[key],
                      data.currency,
                      false,
                      key === "aov" ? 2 : 0,
                    )}
                  </td>
                ))}
                <td className={styles.numeric}>
                  {presentation.sales != null && presentation.sales > 0
                    ? "100%"
                    : "—"}
                </td>
                <td className={styles.numeric}>
                  <Delta
                    value={presentation.sales}
                    previous={presentation.comparisonSales}
                  />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className={styles.note}>
          {data.currency ?? "Currency unavailable"} · times in Central Time (CT)
        </p>
      </section>
    </div>
  );
}
