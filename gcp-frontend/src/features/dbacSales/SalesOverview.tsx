import { useState } from "react";
import type { BusinessChannel, DbacSalesResponse } from "./types";
import { CHANNELS, CHANNEL_LABELS, CHANNEL_COLORS } from "./channelMapping";
import {
  dashboardSales,
  pricingAdjustmentBreakdown,
} from "./fhSalesPresentation";
import {
  AVERAGE_ORDER_VALUE_DESCRIPTION,
  sumKnownValues,
} from "./financialPresentation";
import { TrendChart, type ChartPoint } from "./Charts";
import { HeroAmount, SalesChange, Delta } from "./MetricChange";
import { Skeleton } from "./LoadingSkeleton";
import { formatDate, formatMoney, formatQuantity } from "./utils";
import { downloadCsv } from "./exports";
import styles from "./SalesOverview.module.css";

function Spark({ values, down }: { values: (number | null)[]; down: boolean }) {
  const known = values.filter((v): v is number => v !== null);
  if (!known.length) return <span />;
  const min = Math.min(...known),
    span = Math.max(...known) - min || 1;
  let connected = false;
  const path = values
    .map((v, i) => {
      if (v === null) {
        connected = false;
        return "";
      }
      const command = connected ? "L" : "M";
      connected = true;
      return `${command}${(i / Math.max(1, values.length - 1)) * 56},${25 - ((v - min) / span) * 22}`;
    })
    .join(" ");
  return (
    <svg
      viewBox="0 0 56 28"
      aria-hidden="true"
      style={{ color: down ? "var(--danger, #ff5252)" : "var(--dbac-accent)" }}
    >
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SalesOverview({
  data,
  loading,
  selected,
  onSelect,
  onOrders,
  onReview,
  onMissingPrices,
  onPricing,
  onReversals,
  flaggedPeriods,
  periodLabel,
  comparisonLabel = "Same period last year",
}: {
  data: DbacSalesResponse | null;
  loading: boolean;
  selected: "all" | BusinessChannel;
  onSelect: (channel: "all" | BusinessChannel) => void;
  onOrders: (channel: "all" | BusinessChannel) => void;
  onReview?: () => void;
  onMissingPrices?: (comparison?: boolean) => void;
  onPricing?: (channel?: BusinessChannel) => void;
  onReversals?: (channel: BusinessChannel) => void;
  flaggedPeriods: {
    key: string;
    year: number;
    number: number;
    pendingCount: number;
  }[];
  periodLabel: string;
  comparisonLabel?: string;
}) {
  const [inspection, setInspection] = useState<ChartPoint | null>(null);
  const reviewFlagCount = flaggedPeriods.reduce(
    (sum, p) => sum + p.pendingCount,
    0,
  );
  const rows = CHANNELS.map((channel) => {
    const row = data?.channels?.find((r) => r.channel === channel);
    return { channel, row, adjustment: pricingAdjustmentBreakdown(row) };
  });
  const chosen = rows.filter(
    (r) => selected === "all" || r.channel === selected,
  );
  const total = data
    ? sumKnownValues(chosen.map((r) => dashboardSales(r.row)))
    : null;
  const previous = data
    ? sumKnownValues(chosen.map((r) => dashboardSales(r.row, true)))
    : null;
  const all = data
    ? sumKnownValues(rows.map((r) => dashboardSales(r.row)))
    : null;
  const shippingTotal = sumKnownValues(rows.map((r) => r.row?.shipping));
  const allShipping =
    shippingTotal == null ? null : Math.round(shippingTotal * 100) / 100;
  const allAdjustment = pricingAdjustmentBreakdown(data?.current);
  const currency = data?.currency ?? "USD";
  const missingPrices = chosen.reduce(
    (count, r) => count + (r.row?.missingInvoiceOrders ?? 0),
    0,
  );
  const missingPriorPrices = chosen.reduce(
    (count, r) => count + (r.row?.comparisonMissingInvoiceOrders ?? 0),
    0,
  );
  const orders = chosen.reduce((n, r) => n + (r.row?.orders ?? 0), 0);
  // Weight the API's initial reporting values, not the activity-date sales total.
  const initialOrderValue = sumKnownValues(
    chosen.map((r) =>
      r.row?.orders === 0
        ? 0
        : r.row?.aov == null
          ? null
          : r.row.aov * r.row.orders,
    ),
  );
  const averageOrderValue =
    !!data?.currency && orders > 0 && initialOrderValue != null
      ? initialOrderValue / orders
      : null;
  const points =
    data?.series.map((p) => {
      const entries = chosen.map((r) =>
        r.row?.series.find((s) => s.date === p.date),
      );
      return {
        date: p.date,
        comparisonDate: p.comparisonDate,
        value: sumKnownValues(entries.map((r) => dashboardSales(r))),
        comparison: sumKnownValues(entries.map((r) => dashboardSales(r, true))),
      };
    }) ?? [];
  const share = (value: number | null) =>
    all != null && all > 0 && value != null ? (value / all) * 100 : null;
  const exportRows = () =>
    downloadCsv(`shopify-channels-${data?.filters.start}.csv`, [
      [
        "Channel",
        "Orders",
        "Gross",
        "Discounts",
        "Sales reversals",
        "Pricing adjustment",
        "Pricing adjustment added",
        "Pricing adjustment reversed",
        "Shipping",
        "Sales incl. shipping",
        "Average order value",
      ],
      ...rows.map(({ channel, row, adjustment }) => [
        CHANNEL_LABELS[channel],
        row?.orders,
        row?.grossSales,
        row?.discounts,
        row?.refunds,
        row?.invoiceAdjustment,
        adjustment?.added,
        adjustment?.reversed,
        row?.shipping,
        dashboardSales(row),
        data?.currency ? row?.aov : null,
      ]),
      [
        "Total",
        rows.reduce((sum, r) => sum + (r.row?.orders ?? 0), 0),
        null,
        null,
        null,
        data?.current.invoiceAdjustment,
        allAdjustment?.added,
        allAdjustment?.reversed,
        allShipping,
        all == null ? null : Math.round(all * 100) / 100,
        null,
      ],
    ]);
  return (
    <div className={styles.layout}>
      <section className={styles.hero} aria-label="Sales total">
        <p className={styles.eyebrow}>
          {selected === "all"
            ? "Total sales"
            : `${CHANNEL_LABELS[selected]} sales`}{" "}
          · {periodLabel}
          {!loading && missingPrices > 0 ? " · Known values" : ""}
        </p>
        {loading ? (
          <Skeleton width="80%" height={85} />
        ) : (
          <HeroAmount
            value={inspection ? inspection.value : total}
            currency={currency}
          />
        )}
        {selected !== "unclassified" && (
          <div className={styles.change}>
            {loading ? (
              <Skeleton width={260} height={20} />
            ) : (
              <>
                <SalesChange
                  value={inspection ? inspection.value : total}
                  previous={inspection ? inspection.comparison : previous}
                  currency={currency}
                />
                <span>
                  {" "}
                  vs. {comparisonLabel.toLowerCase()}
                  {missingPrices > 0 || missingPriorPrices > 0
                    ? " · Known values"
                    : ""}
                </span>
              </>
            )}
          </div>
        )}
        <p className={styles.eyebrow}>
          {data
            ? inspection
              ? formatDate(inspection.date)
              : `${formatDate(data.filters.start)} – ${formatDate(data.filters.end)} · CT`
            : "\u00a0"}
        </p>
        {!loading &&
          onMissingPrices &&
          (missingPrices > 0 || missingPriorPrices > 0) && (
            <p className={styles.priceNotice}>
              {missingPrices > 0 && (
                <button
                  className={styles.reviewLink}
                  title="Original FH merchandise prices are missing. Known amounts remain included; missing prices are not estimated."
                  onClick={() => onMissingPrices()}
                >
                  ⚑ {missingPrices} FH{" "}
                  {missingPrices === 1 ? "price" : "prices"} missing →
                </button>
              )}
              {missingPriorPrices > 0 && (
                <button
                  className={styles.reviewLink}
                  onClick={() => onMissingPrices(true)}
                >
                  Last year: {missingPriorPrices} FH{" "}
                  {missingPriorPrices === 1 ? "price" : "prices"} missing →
                </button>
              )}
            </p>
          )}
        {loading ? (
          <Skeleton width="100%" height={280} />
        ) : (
          <TrendChart
            key={`${data?.filters.start}:${selected}`}
            points={points}
            currency={currency}
            label={`Sales over ${periodLabel}`}
            comparisonLabel={comparisonLabel}
            variant="overview"
            direction={
              total == null || previous == null
                ? "flat"
                : total < previous
                  ? "down"
                  : "up"
            }
            onInspect={setInspection}
            emptyMessage={
              total === null
                ? "Sales history is incomplete for this period."
                : undefined
            }
          />
        )}
        <div className={styles.metrics}>
          {[
            { label: "Orders", value: formatQuantity(orders) },
            {
              label: "Average order value",
              value: formatMoney(averageOrderValue, currency),
            },
            {
              label: "Discounts",
              value: formatMoney(
                sumKnownValues(chosen.map((r) => r.row?.discounts)),
                currency,
              ),
            },
            {
              label: "Sales reversals",
              value: formatMoney(
                sumKnownValues(chosen.map((r) => r.row?.refunds)),
                currency,
              ),
            },
          ].map((m) => (
            <div
              key={m.label}
              title={
                m.label === "Average order value"
                  ? AVERAGE_ORDER_VALUE_DESCRIPTION
                  : undefined
              }
            >
              <span>{m.label}</span>
              {loading ? (
                <Skeleton width={90} height={28} />
              ) : (
                <strong>{m.value}</strong>
              )}
            </div>
          ))}
        </div>
      </section>
      <aside className={styles.rail} aria-label="Sales by channel">
        <div className={styles.heading}>
          <h2>Channels</h2>
          <button
            onClick={() => {
              setInspection(null);
              onSelect("all");
            }}
            aria-pressed={selected === "all"}
          >
            All
          </button>
        </div>
        {rows.map(({ channel, row }) => (
          <div
            key={channel}
            className={channel === "unclassified" ? styles.flagged : undefined}
          >
            <button
              className={styles.channel}
              data-channel={channel}
              aria-pressed={selected === channel}
              onClick={() => {
                setInspection(null);
                onSelect(channel);
              }}
            >
              <span>
                <strong>{CHANNEL_LABELS[channel]}</strong>
                <small>
                  {loading
                    ? "Loading…"
                    : `${formatQuantity(row?.orders ?? 0)} orders`}
                </small>
              </span>
              {loading ? (
                <Skeleton width={56} height={28} />
              ) : (
                <Spark
                  down={
                    dashboardSales(row) != null &&
                    dashboardSales(row, true) != null &&
                    dashboardSales(row)! < dashboardSales(row, true)!
                  }
                  values={row?.series.map((p) => dashboardSales(p)) ?? []}
                />
              )}
              {loading ? (
                <Skeleton width={80} height={20} />
              ) : (
                <span>
                  {formatMoney(dashboardSales(row), currency, false, 0)}
                </span>
              )}
              <span
                className={channel === "unclassified" ? undefined : styles.pill}
              >
                {channel === "unclassified" ? null : loading ? (
                  <Skeleton width={50} height={20} />
                ) : (
                  <Delta
                    value={dashboardSales(row)}
                    previous={dashboardSales(row, true)}
                  />
                )}
              </span>
            </button>
            {onReview &&
              channel === "unclassified" &&
              flaggedPeriods.length > 0 && (
                <button className={styles.reviewLink} onClick={onReview}>
                  ⚑ Review {reviewFlagCount}{" "}
                  {reviewFlagCount === 1 ? "flag" : "flags"} · P
                  {flaggedPeriods[0].number} →
                </button>
              )}
            {!loading &&
              onMissingPrices &&
              channel === "fh_roasted" &&
              !!row?.missingInvoiceOrders && (
                <button
                  className={styles.reviewLink}
                  onClick={() => onMissingPrices()}
                  title="Known values shown. Original merchandise prices need review."
                >
                  ⚑ {row.missingInvoiceOrders} missing{" "}
                  {row.missingInvoiceOrders === 1 ? "price" : "prices"} →
                </button>
              )}
          </div>
        ))}
      </aside>
      <section className={styles.mix} aria-label="Sales mix">
        <div className={styles.heading}>
          <h2>Sales mix</h2>
          <span>Share of sales</span>
        </div>
        {loading ? (
          <Skeleton width="100%" height={12} />
        ) : (
          <div className={styles.mixBar}>
            {rows.map(({ channel, row }) => {
              const pct = share(dashboardSales(row));
              return pct != null && pct > 0 ? (
                <button
                  key={channel}
                  aria-label={`${CHANNEL_LABELS[channel]} ${pct.toFixed(1)}%`}
                  style={{
                    width: `${pct}%`,
                    background: CHANNEL_COLORS[channel],
                  }}
                  onClick={() => {
                    setInspection(null);
                    onSelect(channel);
                  }}
                />
              ) : null;
            })}
          </div>
        )}
        <div className={styles.mixLegend}>
          {rows.map(({ channel, row }) => (
            <button
              key={channel}
              onClick={() => {
                setInspection(null);
                onSelect(channel);
              }}
            >
              <span>
                <i style={{ background: CHANNEL_COLORS[channel] }} />
                {CHANNEL_LABELS[channel]}
              </span>
              {loading ? (
                <Skeleton width={45} height={20} />
              ) : (
                <strong>
                  {share(dashboardSales(row))?.toFixed(1) ?? "—"}
                  {share(dashboardSales(row)) != null ? "%" : ""}
                </strong>
              )}
            </button>
          ))}
        </div>
      </section>
      <section className={styles.tableSection} aria-label="Sales table">
        <div className={styles.heading}>
          <h2>By channel</h2>
          <div>
            {onPricing && (
              <button disabled={loading} onClick={() => onPricing()}>
                Review order pricing
              </button>
            )}
            <button disabled={loading} onClick={() => onOrders(selected)}>
              View orders
            </button>
            <button disabled={loading} onClick={exportRows}>
              Export CSV
            </button>
          </div>
        </div>
        <div className={styles.tableScroll}>
          <table>
            <thead>
              <tr>
                {[
                  "Channel",
                  "Orders",
                  "Gross",
                  "Discounts",
                  "Sales reversals",
                  "Pricing adjustment",
                  "Shipping",
                  "Sales incl. shipping",
                  "Average order value",
                  "% of sales",
                  "vs. LY",
                ].map((h) => (
                  <th
                    key={h}
                    title={
                      h === "Shipping"
                        ? "Shipping charged to customers, net of shipping reversals. Excludes external freight costs."
                        : h === "Sales reversals"
                          ? "Shopify merchandise reversals at their recorded value. Reversals of recovered value appear under Pricing adjustment."
                          : h === "Pricing adjustment"
                            ? "Added reporting value less reversed reporting value, including discount recoveries and saved pricing decisions."
                            : h === "Average order value"
                              ? AVERAGE_ORDER_VALUE_DESCRIPTION
                              : undefined
                    }
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ channel, row, adjustment }) => (
                <tr key={channel}>
                  <th>
                    <button onClick={() => onOrders(channel)}>
                      <i style={{ background: CHANNEL_COLORS[channel] }} />
                      {CHANNEL_LABELS[channel]}
                    </button>
                  </th>
                  {loading ? (
                    <td colSpan={10}>
                      <Skeleton width="100%" height={24} />
                    </td>
                  ) : (
                    <>
                      <td>{formatQuantity(row?.orders ?? 0)}</td>
                      {[
                        row?.grossSales,
                        row?.discounts,
                        row?.refunds,
                        row?.invoiceAdjustment,
                        row?.shipping,
                        dashboardSales(row),
                        row?.aov,
                      ].map((v, i) => (
                        <td key={i}>
                          {i === 3 &&
                          onReversals &&
                          adjustment &&
                          adjustment.reversed > 0 ? (
                            <button
                              type="button"
                              className={styles.pricingAdjustment}
                              onClick={() => onReversals(channel)}
                              aria-label={`${CHANNEL_LABELS[channel]} pricing adjustment: ${formatMoney(adjustment.net, currency)} net, ${formatMoney(adjustment.added, currency)} added, ${formatMoney(adjustment.reversed, currency)} reversed. Review reversals.`}
                            >
                              <span>
                                {formatMoney(adjustment.net, currency)}
                              </span>
                              <small>
                                +{formatMoney(adjustment.added, currency)} added
                              </small>
                              <small className={styles.pricingReversed}>
                                −{formatMoney(adjustment.reversed, currency)}{" "}
                                reversed
                              </small>
                              <span className={styles.pricingReview}>
                                Review reversals →
                              </span>
                            </button>
                          ) : (
                            formatMoney(
                              v ?? null,
                              i === 6 ? (data?.currency ?? null) : currency,
                              false,
                              i === 6 ? 2 : 0,
                            )
                          )}
                        </td>
                      ))}
                      <td>
                        {share(dashboardSales(row))?.toFixed(1) ?? "—"}
                        {share(dashboardSales(row)) != null ? "%" : ""}
                      </td>
                      <td>
                        {channel !== "unclassified" && (
                          <Delta
                            value={dashboardSales(row)}
                            previous={dashboardSales(row, true)}
                          />
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <td>
                  {loading
                    ? "—"
                    : formatQuantity(
                        rows.reduce((n, r) => n + (r.row?.orders ?? 0), 0),
                      )}
                </td>
                <td colSpan={4} />
                <td>{loading ? "—" : formatMoney(allShipping, currency)}</td>
                <td>{loading ? "—" : formatMoney(all, currency)}</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className={styles.footnote}>
          Shipping includes saved shipping corrections and recorded shipping
          reversals. Carrier costs are excluded.
          {onReview
            ? " Historical workbook exclusions remain flagged under Order review → Historical."
            : " Historical workbook exclusions remain excluded from reported sales."}
        </p>
        <details className={styles.ruleNote}>
          <summary>Pricing rules</summary>
          <p>
            Fully discounted FH Roasted merchandise uses its recorded original
            value. Partial discounts and returns are retained. Missing original
            prices are flagged, never estimated. Shipping uses Shopify charges
            unless an order has a saved shipping correction.
          </p>
          <p>
            Saved order decisions replace the default. Price adjustments are
            shown separately. Gross, discounts and reversals keep their captured
            Shopify values. Average order value includes initial merchandise
            pricing adjustments and excludes shipping, tax and later changes.
          </p>
          <p>
            Returns and price edits can reverse previously added reporting
            value. A fully discounted return can have a $0 Shopify sales
            reversal while reversing recovered value under Pricing adjustment.
          </p>
        </details>
      </section>
    </div>
  );
}
