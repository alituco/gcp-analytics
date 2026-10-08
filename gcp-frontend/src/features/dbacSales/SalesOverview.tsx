import { useState } from "react";
import type { BusinessChannel, DbacSalesResponse } from "./types";
import { CHANNELS, CHANNEL_LABELS, CHANNEL_COLORS } from "./channelMapping";
import { displaySales } from "./freightPresentation";
import { sumKnownValues } from "./financialPresentation";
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
  flags,
  periodLabel,
}: {
  data: DbacSalesResponse | null;
  loading: boolean;
  selected: "all" | BusinessChannel;
  onSelect: (channel: "all" | BusinessChannel) => void;
  onOrders: (channel: "all" | BusinessChannel) => void;
  onReview: () => void;
  flags: number;
  periodLabel: string;
}) {
  const [inspection, setInspection] = useState<ChartPoint | null>(null);
  const rows = CHANNELS.map((channel) => ({
    channel,
    row: data?.channels?.find((r) => r.channel === channel),
  }));
  const chosen = rows.filter(
    (r) => selected === "all" || r.channel === selected,
  );
  const total = data
    ? sumKnownValues(chosen.map((r) => displaySales(r.row, true)))
    : null;
  const previous = data
    ? sumKnownValues(chosen.map((r) => displaySales(r.row, true, false, true)))
    : null;
  const all = data
    ? sumKnownValues(rows.map((r) => displaySales(r.row, true)))
    : null;
  const currency = data?.currency ?? "USD";
  const orders = chosen.reduce((n, r) => n + (r.row?.orders ?? 0), 0);
  const initial = sumKnownValues(
    chosen.map((r) =>
      r.row?.orders === 0
        ? 0
        : r.row?.aov == null
          ? null
          : r.row.aov * r.row.orders,
    ),
  );
  const points =
    data?.series.map((p) => {
      const entries = chosen.map((r) =>
        r.row?.series.find((s) => s.date === p.date),
      );
      return {
        date: p.date,
        comparisonDate: p.comparisonDate,
        value: sumKnownValues(entries.map((r) => displaySales(r, true))),
        comparison: sumKnownValues(
          entries.map((r) => displaySales(r, true, false, true)),
        ),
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
        "Sales incl. shipping",
        "AOV",
      ],
      ...rows.map(({ channel, row }) => [
        CHANNEL_LABELS[channel],
        row?.orders,
        row?.grossSales,
        row?.discounts,
        row?.refunds,
        displaySales(row, true),
        row?.aov,
      ]),
    ]);
  return (
    <div className={styles.layout}>
      <section className={styles.hero} aria-label="Sales total">
        <p className={styles.eyebrow}>
          {selected === "all"
            ? "Total sales"
            : `${CHANNEL_LABELS[selected]} sales`}{" "}
          · {periodLabel}
        </p>
        {loading ? (
          <Skeleton width="80%" height={85} />
        ) : (
          <HeroAmount
            value={inspection ? inspection.value : total}
            currency={currency}
          />
        )}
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
              <span> vs. same period last year</span>
            </>
          )}
        </div>
        <p className={styles.eyebrow}>
          {data
            ? inspection
              ? formatDate(inspection.date)
              : `${formatDate(data.filters.start)} – ${formatDate(data.filters.end)} · CT`
            : "\u00a0"}
        </p>
        {loading ? (
          <Skeleton width="100%" height={280} />
        ) : (
          <TrendChart
            key={`${data?.filters.start}:${selected}`}
            points={points}
            currency={currency}
            label="Sales over the fiscal period"
            comparisonLabel="Same period last year"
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
              label: "AOV",
              value: formatMoney(
                orders && initial != null ? initial / orders : null,
                currency,
              ),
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
            <div key={m.label}>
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
                    displaySales(row, true) != null &&
                    displaySales(row, true, false, true) != null &&
                    displaySales(row, true)! <
                      displaySales(row, true, false, true)!
                  }
                  values={row?.series.map((p) => displaySales(p, true)) ?? []}
                />
              )}
              {loading ? (
                <Skeleton width={80} height={20} />
              ) : (
                <span>
                  {formatMoney(displaySales(row, true), currency, false, 0)}
                </span>
              )}
              <span className={styles.pill}>
                {loading ? (
                  <Skeleton width={50} height={20} />
                ) : (
                  <Delta
                    value={displaySales(row, true)}
                    previous={displaySales(row, true, false, true)}
                  />
                )}
              </span>
            </button>
            {channel === "unclassified" && (
              <button className={styles.reviewLink} onClick={onReview}>
                ⚑ {flags ? `${flags} workbook flags` : "Review orders"} →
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
              const pct = share(displaySales(row, true));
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
                  {share(displaySales(row, true))?.toFixed(1) ?? "—"}
                  {share(displaySales(row, true)) != null ? "%" : ""}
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
                  "Sales¹",
                  "AOV",
                  "% of sales",
                  "vs. LY",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ channel, row }) => (
                <tr key={channel}>
                  <th>
                    <button onClick={() => onOrders(channel)}>
                      <i style={{ background: CHANNEL_COLORS[channel] }} />
                      {CHANNEL_LABELS[channel]}
                    </button>
                  </th>
                  {loading ? (
                    <td colSpan={8}>
                      <Skeleton width="100%" height={24} />
                    </td>
                  ) : (
                    <>
                      <td>{formatQuantity(row?.orders ?? 0)}</td>
                      {[
                        row?.grossSales,
                        row?.discounts,
                        row?.refunds,
                        displaySales(row, true),
                        row?.aov,
                      ].map((v, i) => (
                        <td key={i}>
                          {formatMoney(
                            v ?? null,
                            currency,
                            false,
                            i === 4 ? 2 : 0,
                          )}
                        </td>
                      ))}
                      <td>
                        {share(displaySales(row, true))?.toFixed(1) ?? "—"}
                        {share(displaySales(row, true)) != null ? "%" : ""}
                      </td>
                      <td>
                        <Delta
                          value={displaySales(row, true)}
                          previous={displaySales(row, true, false, true)}
                        />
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
                <td colSpan={3} />
                <td>{loading ? "—" : formatMoney(all, currency)}</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className={styles.footnote}>
          ¹ Net merchandise sales + shipping. Historical workbook exclusions
          remain flagged under Unclassified.
        </p>
      </section>
    </div>
  );
}
