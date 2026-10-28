import { useEffect, useMemo, useRef, useState } from "react";
import { TrendChart } from "./Charts";
import { CHANNEL_COLORS, CHANNEL_LABELS } from "./channelMapping";
import { Skeleton } from "./LoadingSkeleton";
import {
  rankedPerformanceItems,
  unitComparison,
  type ItemPerformanceSort,
} from "./itemPerformancePresentation";
import type { DbacItem, DbacSalesResponse } from "./types";
import { formatMoney, formatQuantity, itemLabel } from "./utils";
import styles from "./ItemPerformance.module.css";

type DateRange = { start: string; end: string } | null | undefined;
const rangeFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function PeriodLabel({ label, range }: { label: string; range: DateRange }) {
  return (
    <span className={styles.periodLabel}>
      {label}
      {range && (
        <small>
          {rangeFormatter.formatRange(
            new Date(`${range.start}T12:00:00Z`),
            new Date(`${range.end}T12:00:00Z`),
          )}
        </small>
      )}
    </span>
  );
}

const SORT_COLUMNS: { column: ItemPerformanceSort["column"]; label: string }[] =
  [
    { column: "quantity", label: "Net units" },
    { column: "comparisonQuantity", label: "Last year" },
    { column: "change", label: "vs. LY" },
  ];

function UnitChange({
  current,
  previous,
}: {
  current: number | null;
  previous: number | null;
}) {
  const change = unitComparison(current, previous);
  return (
    <span className={styles[change.direction]} title={change.description}>
      {change.label}
    </span>
  );
}

function ItemSkeleton({ detail }: { detail: boolean }) {
  return (
    <div aria-busy="true">
      <span className={styles.srOnly} role="status">
        Loading item performance…
      </span>
      {detail ? (
        <>
          <div className={styles.identity}>
            <Skeleton width="65%" height={28} />
            <Skeleton width="35%" />
            <Skeleton width={120} />
          </div>
          <div className={styles.metrics}>
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i}>
                <Skeleton width="70%" />
                <Skeleton width="60%" height={32} />
              </div>
            ))}
          </div>
          <div className={styles.chartSkeleton}>
            <Skeleton height="100%" />
          </div>
          <div className={styles.sectionHeading}>
            <Skeleton width={130} height={22} />
          </div>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className={styles.channelSkeleton}>
              <Skeleton width="80%" />
              <Skeleton height={12} />
              <Skeleton width="60%" />
              <Skeleton width="60%" />
              <Skeleton width="60%" />
            </div>
          ))}
        </>
      ) : (
        <>
          <div className={styles.tableHeading} aria-hidden="true">
            <span />
            <span>Item</span>
            <span>Net units</span>
            <span>Last year</span>
            <span>vs. LY</span>
            <span />
          </div>
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={styles.rowSkeleton}>
              <Skeleton width={18} />
              <div className={styles.identity}>
                <Skeleton width={`${70 + (i % 3) * 8}%`} />
                <Skeleton width="40%" height={10} />
              </div>
              <Skeleton width="65%" />
              <Skeleton width="65%" />
              <Skeleton width="65%" />
              <span />
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function ItemChannels({
  item,
  currentRange,
  previousRange,
}: {
  item: DbacItem;
  currentRange: DateRange;
  previousRange: DateRange;
}) {
  const channels = item.channels;
  if (!channels?.length)
    return <p className={styles.empty}>Channel breakdown unavailable.</p>;
  const values = channels
    .flatMap((row) => [row.quantity, row.comparisonQuantity])
    .filter(
      (value): value is number => value != null && Number.isFinite(value),
    );
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const zero = (-min / span) * 100;
  const bar = (value: number | null, color: string) =>
    value == null || !Number.isFinite(value) ? null : (
      <span
        className={styles.bar}
        style={{
          left: `${((Math.min(0, value) - min) / span) * 100}%`,
          width: `${(Math.abs(value) / span) * 100}%`,
          background: color,
        }}
      />
    );
  return (
    <>
      <div className={styles.channelHeading} aria-hidden="true">
        <span>Channel</span>
        <span />
        <PeriodLabel label="Net units" range={currentRange} />
        <PeriodLabel label="Last year" range={previousRange} />
        <span>vs. LY</span>
      </div>
      <ul className={styles.channels} aria-label="Net units by channel">
        {channels.map((row) => {
          const previous = row.comparisonQuantity;
          return (
            <li key={row.channel} className={styles.channelRow}>
              <span className={styles.channelName}>
                <i style={{ background: CHANNEL_COLORS[row.channel] }} />
                {CHANNEL_LABELS[row.channel]}
              </span>
              <div className={styles.bars} aria-hidden="true">
                <div className={styles.barTrack}>
                  {zero > 0 && <i style={{ left: `${zero}%` }} />}
                  {bar(row.quantity, CHANNEL_COLORS[row.channel])}
                </div>
                <div className={styles.barTrack}>
                  {zero > 0 && <i style={{ left: `${zero}%` }} />}
                  {bar(previous, "var(--dbac-muted)")}
                </div>
              </div>
              <span className={styles.number}>
                <small>
                  <PeriodLabel label="Net units" range={currentRange} />
                </small>
                {formatQuantity(row.quantity)}
              </span>
              <span className={styles.number}>
                <small>
                  <PeriodLabel label="Last year" range={previousRange} />
                </small>
                {formatQuantity(previous)}
              </span>
              <span className={styles.number}>
                <small>vs. LY</small>
                <UnitChange current={row.quantity} previous={previous} />
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function ItemPerformance({
  data,
  loading,
  periodLabel,
}: {
  data: DbacSalesResponse | null;
  loading: boolean;
  periodLabel: string;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<ItemPerformanceSort>({
    column: "quantity",
    direction: "desc",
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const restoreId = useRef<string | null>(null);
  const containerRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const comparisonAvailable =
    !!data?.coverage.itemComparisonAvailable &&
    data.coverage.itemComparisonFinancialComplete !== false;
  const ranked = useMemo(
    () =>
      rankedPerformanceItems(data?.items ?? [], "", sort, comparisonAvailable),
    [data?.items, sort, comparisonAvailable],
  );
  const items = useMemo(
    () => rankedPerformanceItems(ranked, search, sort, comparisonAvailable),
    [ranked, search, sort, comparisonAvailable],
  );
  const ranks = useMemo(
    () => new Map(ranked.map((item, index) => [item.id, index + 1])),
    [ranked],
  );
  const item = data?.items.find((row) => row.id === selectedId);
  const previous = comparisonAvailable
    ? (item?.comparisonQuantity ?? null)
    : null;

  useEffect(() => {
    if (selectedId) titleRef.current?.focus();
    else if (restoreId.current) {
      const id = restoreId.current;
      const button = Array.from(
        containerRef.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-item-id]",
        ) ?? [],
      ).find((node) => node.dataset.itemId === id);
      button?.focus();
      restoreId.current = null;
    }
  }, [selectedId]);

  const back = () => {
    restoreId.current = selectedId;
    setSelectedId(null);
  };
  return (
    <section
      ref={containerRef}
      className={styles.page}
      aria-label="Item performance"
    >
      {selectedId ? (
        <>
          <button className={styles.back} onClick={back}>
            ← All items
          </button>
          {loading && !data ? (
            <ItemSkeleton detail />
          ) : !item ? (
            <div className={styles.empty}>
              This item is not available in the selected period.
            </div>
          ) : (
            <>
              <div className={styles.detailHeading}>
                <div className={styles.identity}>
                  <h2 ref={titleRef} tabIndex={-1}>
                    {item.title}
                  </h2>
                  {item.variantTitle &&
                    item.variantTitle !== "Default Title" && (
                      <p>{item.variantTitle}</p>
                    )}
                  <div className={styles.metadata}>
                    {item.sku && <span>SKU {item.sku}</span>}
                    <span>{periodLabel}</span>
                  </div>
                </div>
              </div>
              <div className={styles.metrics}>
                <div>
                  <PeriodLabel label="Net units" range={data?.filters} />
                  <strong>{formatQuantity(item.quantity)}</strong>
                </div>
                <div>
                  <PeriodLabel
                    label="Last year"
                    range={data?.itemComparisonPeriod}
                  />
                  <strong>{formatQuantity(previous)}</strong>
                </div>
                <div>
                  <span>vs. last year</span>
                  <strong className={styles.metricChange}>
                    <UnitChange current={item.quantity} previous={previous} />
                  </strong>
                </div>
                <div>
                  <div className={styles.salesCaption}>
                    Shopify product sales{" "}
                    <details className={styles.info}>
                      <summary aria-label="About Shopify product sales">
                        i
                      </summary>
                      <p>
                        After discounts and reversals. Excludes shipping, tax
                        and reporting price adjustments.
                      </p>
                    </details>
                  </div>
                  <strong className={styles.money}>
                    {formatMoney(item.netSales, data?.currency)}
                  </strong>
                </div>
              </div>
              {item.quantity == null && (
                <p className={styles.notice}>
                  Item data is incomplete for this period.
                </p>
              )}
              <div className={styles.trend}>
                <div className={styles.sectionHeading}>
                  <h3>Net units over time</h3>
                </div>
                <TrendChart
                  key={`${item.id}:${data?.filters.start}:${data?.filters.end}`}
                  points={item.series.map((point) => ({
                    date: point.date,
                    comparisonDate: point.comparisonDate,
                    value: point.quantity,
                    comparison: comparisonAvailable
                      ? point.comparisonQuantity
                      : null,
                  }))}
                  metric="quantity"
                  currency={data?.currency ?? null}
                  comparisonLabel="Last year"
                  label={`${itemLabel(item)} net units, current period and last year`}
                  emptyMessage={
                    item.quantity == null
                      ? "Item data is incomplete for this period."
                      : "No item activity in this period."
                  }
                />
              </div>
              <div className={styles.channelSection}>
                <div className={styles.sectionHeading}>
                  <h3>Channels</h3>
                  <span>Net units</span>
                </div>
                <ItemChannels
                  item={item}
                  currentRange={data?.filters}
                  previousRange={data?.itemComparisonPeriod}
                />
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className={styles.heading}>
            <div>
              <h2>Most sold items</h2>
              {periodLabel && <p>{periodLabel}</p>}
            </div>
            <label className={styles.search}>
              <span className={styles.srOnly}>
                Search items by name, variant or SKU
              </span>
              <input
                type="search"
                placeholder="Search items"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                disabled={loading && !data}
              />
            </label>
          </div>
          {data?.coverage.financialComplete === false && (
            <p className={styles.notice}>
              Item data is incomplete for this period.
            </p>
          )}
          {loading && !data ? (
            <ItemSkeleton detail={false} />
          ) : !data ? (
            <p className={styles.empty}>Item data unavailable.</p>
          ) : items.length === 0 ? (
            <p className={styles.empty}>
              {search.trim()
                ? "No items match your search."
                : "No item activity in this period."}
            </p>
          ) : (
            <>
              <div
                className={`${styles.tableHeading} ${styles.sortHeading}`}
                role="group"
                aria-label="Sort items"
              >
                <span />
                <span>Item</span>
                {SORT_COLUMNS.map(({ column, label }) => {
                  const active = sort.column === column;
                  const nextDirection =
                    active && sort.direction === "desc" ? "asc" : "desc";
                  return (
                    <button
                      key={column}
                      className={styles.sortButton}
                      data-sort-column={column}
                      aria-pressed={active}
                      aria-label={`${label}: sort ${nextDirection === "asc" ? "ascending" : "descending"}`}
                      title={
                        active
                          ? `Sorted ${sort.direction === "asc" ? "ascending" : "descending"}`
                          : `Sort by ${label}`
                      }
                      onClick={() =>
                        setSort({ column, direction: nextDirection })
                      }
                    >
                      {label}
                      {active && (
                        <span aria-hidden="true">
                          {sort.direction === "desc" ? "↓" : "↑"}
                        </span>
                      )}
                    </button>
                  );
                })}
                <span />
              </div>
              <span className={styles.srOnly} role="status">
                Sorted by{" "}
                {
                  SORT_COLUMNS.find(({ column }) => column === sort.column)
                    ?.label
                }
                , {sort.direction === "asc" ? "ascending" : "descending"}
              </span>
              <ol
                className={styles.leaderboard}
                aria-label="Items ranked by net units sold"
              >
                {items.map((row) => {
                  const lastYear = comparisonAvailable
                    ? row.comparisonQuantity
                    : null;
                  return (
                    <li key={row.id}>
                      <button
                        data-item-id={row.id}
                        className={styles.itemRow}
                        onClick={() => setSelectedId(row.id)}
                        aria-label={`View ${itemLabel(row)}, ${formatQuantity(row.quantity)} net units, ${formatQuantity(lastYear)} last-year units, ${unitComparison(row.quantity, lastYear).label} vs. last year`}
                      >
                        <span className={styles.rank}>{ranks.get(row.id)}</span>
                        <span className={styles.itemName}>
                          <strong>{row.title}</strong>
                          {row.variantTitle &&
                            row.variantTitle !== "Default Title" && (
                              <span>{row.variantTitle}</span>
                            )}
                          {row.sku && <small>SKU {row.sku}</small>}
                        </span>
                        <span className={styles.number}>
                          <small>Net units</small>
                          {formatQuantity(row.quantity)}
                        </span>
                        <span className={styles.number}>
                          <small>Last year</small>
                          {formatQuantity(lastYear)}
                        </span>
                        <span className={styles.number}>
                          <small>vs. LY</small>
                          <UnitChange
                            current={row.quantity}
                            previous={lastYear}
                          />
                        </span>
                        <span className={styles.arrow} aria-hidden="true">
                          →
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}
