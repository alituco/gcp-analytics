import type { ExistingSalesProps } from "@/src/features/mooyahSales/createSalesPage";
import Link from "next/link";
import { useEffect, useState } from "react";
import Seo from "@/shared/layouts-components/seo/seo";
import { formatLocalYMD } from "@/src/lib/dates/ymd";
import {
  analyticsBrandLabel,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { fetchStores } from "../api/hourlySalesApi";
import type { HourlyPeriod, HourlyStore } from "../api/types";
import { useHourlySales } from "../hooks/useHourlySales";
import styles from "./HourlySales.module.css";

const periods = {
  DAY: "Single day",
  WTD: "This week",
  PTD: "This period",
  QTD: "This quarter",
  YTD: "This year",
};
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});
const money = currency.format;
const shortDate = (date: string) =>
  new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
function daysAgo(days: number) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return formatLocalYMD(date);
}
function changeClass(value: number | null) {
  return value === null || value === 0
    ? styles.flat
    : value > 0
      ? styles.pos
      : styles.neg;
}
function Change({ value }: { value: number | null }) {
  return (
    <span className={changeClass(value)}>
      {value === null
        ? "—"
        : (value > 0 ? "▲ " : value < 0 ? "▼ " : "") +
          Math.abs(value).toFixed(1) +
          "%"}
    </span>
  );
}

type ReportProps = Parameters<typeof useHourlySales>[0];
function Report(props: ReportProps) {
  const { dash, err, tableRows, cardTotals, days, curHourly, lyHourly } =
    useHourlySales(props);
  const [selection, select] = useState<string | null>(null);
  if (err) return <p role="alert">{err}</p>;
  if (!dash) return <p role="status">Loading hourly sales…</p>;
  const singleDay = props.period === "DAY";
  const day = props.weekday === "ALL" ? "day" : weekdays[Number(props.weekday)];
  const comparison = dash.comparison;
  const hasComparison = props.brand !== "mooyah" || Boolean(comparison?.days);
  if (props.brand === "mooyah" && !dash.current.hourly.length)
    return <p>No Plum hourly report is available for these filters.</p>;
  if (!days)
    return (
      <p>
        No {day} falls in this period through {shortDate(props.asOf)}.
      </p>
    );
  const chartHours = [...curHourly, ...lyHourly];
  const activeHours = chartHours.filter(
    (row) => Number(row.net_sales) || Number(row.orders_count),
  );
  const recorded = new Set(
    (activeHours.length || !comparison?.partial ? activeHours : chartHours).map(
      (row) => Number(row.hour),
    ),
  );
  const rows = tableRows.filter((row) => recorded.has(row.hour));
  if (!rows.length) return <p>No hourly sales activity for these filters.</p>;
  const selected =
    rows.find((row) => row.hourLabel === selection) ??
    rows.reduce((best, row) => (row.curSales > best.curSales ? row : best));
  const selectedIndex = rows.indexOf(selected);
  const values = rows.flatMap((row) => [row.curSales, row.lySales]);
  const low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const scale = high - low || 1;
  const barStyle = (value: number) => ({
    bottom: ((Math.min(value, 0) - low) / scale) * 100 + "%",
    height: (Math.abs(value) / scale) * 100 + "%",
  });
  const { curAvg, compareCurAvg, lyAvg, netPct } = cardTotals;
  const chartDays = comparison?.days || days;
  const partialComparison = hasComparison && comparison?.partial;
  return (
    <div className={styles.grid}>
      <div>
        <section
          className={styles.sum}
          aria-label={singleDay ? "Daily sales" : "Average sales"}
        >
          <div className={styles.k}>
            {singleDay
              ? `Sales · ${shortDate(props.asOf)}`
              : `Average ${day} · ${shortDate(dash.range.start)} – ${shortDate(dash.range.end)}`}
          </div>
          <div className={styles.num}>{money(curAvg)}</div>
          <div className={styles.say}>
            {!hasComparison ? (
              "Last year unavailable"
            ) : partialComparison ? (
              <>
                {comparison.storeDays} matched{" "}
                {singleDay ? "store" : "store-day"}
                {comparison.storeDays === 1 ? "" : "s"} · {money(compareCurAvg)}{" "}
                vs {money(lyAvg)} last year <Change value={netPct} />
              </>
            ) : netPct === null || netPct === 0 ? (
              <>
                {singleDay ? "Same weekday last year" : "Last year averaged"}{" "}
                {money(lyAvg)}.
              </>
            ) : (
              <>
                That’s{" "}
                <b className={changeClass(netPct)}>
                  {Math.abs(netPct).toFixed(1)}% {netPct > 0 ? "more" : "less"}
                </b>{" "}
                than {singleDay ? "the same weekday last year" : "last year"} (
                {money(lyAvg)}).
              </>
            )}
          </div>
        </section>
        <section className={styles.chart}>
          <div className={styles.heading}>
            <h2>Sales by hour</h2>
            <span>
              {partialComparison ? "Matched stores and dates" : "Select a bar"}
            </span>
          </div>
          <div className={styles.hourDetail}>
            <button
              type="button"
              className={styles.step}
              aria-label="Previous hour with activity"
              disabled={selectedIndex === 0}
              onClick={() => select(rows[selectedIndex - 1].hourLabel)}
            >
              <i aria-hidden="true" className="ri-arrow-left-s-line" />
            </button>
            <div className={styles.info} aria-live="polite">
              <b>{selected.hourLabel}</b>
              <b>{money(selected.curSales)}</b>
              {hasComparison && (
                <>
                  <span>vs {money(selected.lySales)} last year</span>
                  <Change value={selected.pct} />
                </>
              )}
            </div>
            <button
              type="button"
              className={styles.step}
              aria-label="Next hour with activity"
              disabled={selectedIndex === rows.length - 1}
              onClick={() => select(rows[selectedIndex + 1].hourLabel)}
            >
              <i aria-hidden="true" className="ri-arrow-right-s-line" />
            </button>
          </div>
          <div className={styles.plot}>
            {rows.map((row, index) => (
              <button
                type="button"
                key={row.hourLabel}
                className={styles.slot}
                aria-label={
                  row.hourLabel +
                  ", this year " +
                  money(row.curSales) +
                  (hasComparison ? ", last year " + money(row.lySales) : "")
                }
                aria-pressed={row === selected}
                onClick={() => select(row.hourLabel)}
              >
                {hasComparison && (
                  <i
                    className={styles.priorBar}
                    style={barStyle(row.lySales)}
                  />
                )}
                <i className={styles.bar} style={barStyle(row.curSales)} />
                {index % Math.max(1, Math.ceil(rows.length / 7)) === 0 && (
                  <small>{row.hourLabel.toLowerCase().replace("m", "")}</small>
                )}
              </button>
            ))}
          </div>
          <div className={styles.legend}>
            <span>This year</span>
            {hasComparison && <span>Last year</span>}
          </div>
        </section>
      </div>
      <section>
        <div className={styles.heading}>
          <h2>Every hour</h2>
          <span>
            {partialComparison
              ? "Matched stores and dates"
              : singleDay
                ? shortDate(props.asOf)
                : `average ${day}`}
          </span>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Hour</th>
              <th>This year</th>
              <th>Last year</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.hourLabel}
                data-selected={row === selected}
                onClick={() => select(row.hourLabel)}
              >
                <th scope="row">
                  <button
                    type="button"
                    aria-pressed={row === selected}
                    onClick={() => select(row.hourLabel)}
                  >
                    {row.hourLabel}
                  </button>
                </th>
                <td>{money(row.curSales)}</td>
                <td>{hasComparison ? money(row.lySales) : "—"}</td>
                <td>
                  <Change value={row.pct} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Whole day</th>
              <td>{money(compareCurAvg)}</td>
              <td>{hasComparison ? money(lyAvg) : "—"}</td>
              <td>
                <Change value={netPct} />
              </td>
            </tr>
          </tfoot>
        </table>
        {!singleDay && (
          <small className={styles.flat}>
            {chartDays} {day}
            {chartDays === 1 ? "" : "s"} averaged
          </small>
        )}
      </section>
    </div>
  );
}

export default function HourlySalesDashboard({
  brand,
  brands,
  onBrandChange,
}: ExistingSalesProps) {
  const [stores, setStores] = useState<
    Partial<Record<AnalyticsBrand, HourlyStore[]>>
  >({});
  const [store, setStore] = useState("ALL");
  const [period, setPeriod] = useState<HourlyPeriod>(
    brand === "mooyah" ? "DAY" : "PTD",
  );
  const [weekday, setWeekday] = useState("ALL");
  const [through, setThrough] = useState("yesterday");
  const yesterday = daysAgo(1),
    before = daysAgo(2);
  const [custom, setCustom] = useState(yesterday);
  const [error, setError] = useState("");
  const [refreshKey, refresh] = useState(0);
  const asOf =
    through === "yesterday"
      ? yesterday
      : through === "before"
        ? before
        : custom;
  useEffect(() => {
    let active = true;
    async function load() {
      await Promise.all(
        brands.map(async (b) => {
          const list = await fetchStores(b);
          if (active) setStores((prev) => ({ ...prev, [b]: list }));
        }),
      );
    }
    setError("");
    load().catch((e) => {
      if (active)
        setError(
          e instanceof Error
            ? e.message
            : "Could not load hourly sales filters.",
        );
    });
    return () => {
      active = false;
    };
  }, [brands, refreshKey]);
  const min = brand === "dunn_brothers" ? "2025-01-01" : undefined;
  const reportDate = min && asOf < min ? min : asOf;
  return (
    <main className={styles.page}>
      <Seo title="Hourly Sales" />
      <header className={styles.header}>
        <div>
          <nav aria-label="Breadcrumb">
            <Link href="/app/analytics">Analytics</Link> / Hourly Sales
          </nav>
          <h1>Hourly Sales</h1>
        </div>
        <div className={styles.controls}>
          <select
            aria-label="Store"
            className={"form-select " + styles.full}
            value={brand ? brand + "|" + store : ""}
            onChange={(e) => {
              const [key, id] = e.target.value.split("|");
              const next = brands.find((b) => b === key);
              if (next) {
                if (next !== brand) onBrandChange(next);
                setStore(id);
              }
            }}
          >
            {brands.map((b) => (
              <optgroup key={b} label={analyticsBrandLabel(b)}>
                {(stores[b] ?? [{ id: "ALL", name: "All stores" }]).map((s) => (
                  <option key={s.id} value={b + "|" + s.id}>
                    {s.id === "ALL"
                      ? "All " + analyticsBrandLabel(b) + " stores"
                      : s.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select
            aria-label="Period"
            className="form-select"
            value={period}
            onChange={(e) => {
              const next = e.target.value as HourlyPeriod;
              if (next === "DAY") {
                setCustom(reportDate);
                setThrough("custom");
              }
              setPeriod(next);
            }}
          >
            {Object.entries(periods).map(([p, label]) => (
              <option key={p} value={p}>
                {p === "DAY" ? label : `${label} (${p})`}
              </option>
            ))}
          </select>
          {period !== "DAY" && (
            <>
              <select
                aria-label="Days"
                className="form-select"
                value={weekday}
                onChange={(e) => setWeekday(e.target.value)}
              >
                <option value="ALL">Every day</option>
                {weekdays.map((d, i) => (
                  <option key={d} value={i}>
                    {d}s
                  </option>
                ))}
              </select>
              <select
                aria-label="Through"
                className={"form-select " + styles.full}
                value={through}
                onChange={(e) => setThrough(e.target.value)}
              >
                <option value="yesterday">
                  Through yesterday ({shortDate(yesterday)})
                </option>
                <option value="before">
                  Through the day before ({shortDate(before)})
                </option>
                <option value="custom">Pick a date…</option>
              </select>
            </>
          )}
          {(period === "DAY" || through === "custom") && (
            <input
              aria-label={period === "DAY" ? "Sales date" : "As of date"}
              className={
                period === "DAY"
                  ? "form-control"
                  : "form-control " + styles.full
              }
              type="date"
              value={reportDate}
              min={min}
              max={yesterday}
              onChange={(e) => {
                if (e.target.value && e.target.validity.valid)
                  setCustom(e.target.value);
              }}
            />
          )}
        </div>
      </header>
      {error && (
        <p role="alert">
          {error} <button onClick={() => refresh((n) => n + 1)}>Retry</button>
        </p>
      )}
      {brand ? (
        <Report
          key={[brand, store, period, reportDate, weekday, refreshKey].join(
            "|",
          )}
          brand={brand}
          selectedStoreId={store}
          period={period}
          asOf={reportDate}
          weekday={period === "DAY" ? "ALL" : weekday}
          refreshKey={refreshKey}
        />
      ) : (
        !error && <p role="status">Loading hourly sales…</p>
      )}
    </main>
  );
}
