import { useEffect, useState } from "react";
import Link from "next/link";
import Seo from "@/shared/layouts-components/seo/seo";
import {
  analyticsBrandLabel,
  isAnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { ApiError } from "@/src/lib/api/client";
import type { SalesBrandControls } from "./createSalesPage";
import {
  fetchSalesReport,
  reportFigures,
  type HourlyPeriod,
  type SalesGrain,
  type SalesReport,
} from "./report";
import SummaryTile from "../weeklySales/components/SummaryTile";
import hourlyStyles from "../hourlySales/components/HourlySales.module.css";
import styles from "./MooyahSalesReport.module.css";

const titles = {
  daily: "Daily Sales",
  weekly: "Weekly Sales",
  hourly: "Hourly Sales",
};
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const money = (cents: number) => currency.format(cents / 100);
const shortDate = (date: string) =>
  dayFormat.format(new Date(date + "T12:00:00Z"));

function SalesPlot({
  series,
  hourly,
  history = false,
}: {
  series: (ReturnType<typeof reportFigures>["series"][number] & {
    coverage?: string;
    priorNetCents?: number | null;
  })[];
  history?: boolean;
  hourly: boolean;
}) {
  const [selection, setSelection] = useState<number | null>(null);
  const peak = series.reduce(
    (best, row, i) =>
      row.present && (best < 0 || row.netCents > series[best].netCents)
        ? i
        : best,
    -1,
  );
  const active =
    selection !== null && series[selection]?.present ? selection : peak;
  if (active < 0) return null;
  const min = Math.min(0, ...series.map((row) => row.netCents));
  const max = Math.max(0, ...series.map((row) => row.netCents));
  const scale = max - min || 1;
  const label = (i: number) =>
    hourly ? series[i].label : shortDate(series[i].label);
  return (
    <div className="px-3 pt-3">
      <div className={hourlyStyles.info} aria-live="polite">
        <b>{label(active)}</b>
        <b>{money(series[active].netCents)}</b>
        <span>
          {series[active].checks.toLocaleString("en-US", {
            maximumFractionDigits: 1,
          })}{" "}
          transactions
        </span>
        {series[active].coverage && <span>{series[active].coverage}</span>}
        {series[active].priorNetCents != null && (
          <span>{money(series[active].priorNetCents)} a year ago</span>
        )}
      </div>
      <div className={hourlyStyles.plot} aria-label="Net sales">
        {series.map((point, i) => (
          <button
            key={point.label}
            type="button"
            className={hourlyStyles.slot}
            disabled={!point.present}
            aria-pressed={i === active}
            aria-label={
              label(i) +
              (point.present ? ", " + money(point.netCents) : ", unavailable")
            }
            onClick={() => setSelection(i)}
          >
            {point.present && (
              <span
                className={hourlyStyles.bar}
                style={{
                  height: (Math.abs(point.netCents) * 100) / scale + "%",
                  bottom:
                    ((Math.min(0, point.netCents) - min) * 100) / scale + "%",
                }}
              />
            )}
            {i % (hourly ? 4 : Math.ceil(series.length / 7)) === 0 && (
              <small>
                {hourly
                  ? point.label.replace(" ", "")
                  : new Intl.DateTimeFormat("en-US", {
                      ...(history
                        ? ({ month: "numeric", day: "numeric" } as const)
                        : ({ weekday: "short" } as const)),
                      timeZone: "UTC",
                    }).format(new Date(point.label + "T12:00:00Z"))}
              </small>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function SalesHistory({
  report,
  weekly,
}: {
  report: SalesReport;
  weekly: boolean;
}) {
  const ranges = weekly ? [4, 8, 12] : [7, 28, 84];
  const [count, setCount] = useState(weekly ? 12 : 7);
  const through = new Date(report.date + "T00:00:00Z");
  const daysBack = weekly
    ? 7 * (count - 1) + ((through.getUTCDay() + 6) % 7)
    : count - 1;
  through.setUTCDate(through.getUTCDate() - daysBack);
  const low = through.toISOString().slice(0, 10);
  const points = report.history.filter((point) => point.start >= low);
  const series = points.map((point) => ({
    label: point.start,
    present:
      point.reported > 0 && point.netCents !== null && point.checks !== null,
    netCents: point.netCents ?? 0,
    checks: point.checks ?? 0,
    priorNetCents: point.priorNetCents,
    coverage:
      point.reported < point.expected
        ? point.reported + " of " + point.expected + " store-days"
        : undefined,
  }));
  return (
    <section className="card custom-card mb-3">
      <div className="card-header d-flex align-items-center justify-content-between flex-wrap gap-2">
        <h2 className="card-title mb-0">
          {weekly ? "Weekly sales trend" : "Daily sales trend"}
        </h2>
        <select
          aria-label="Trend range"
          className="form-select form-select-sm w-auto"
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
        >
          {ranges.map((n) => (
            <option key={n} value={n}>
              {n} {weekly ? "weeks" : "days"}
            </option>
          ))}
        </select>
      </div>
      {series.some((point) => point.present) ? (
        <>
          <SalesPlot series={series} hourly={false} history />
          <details className="px-3 pb-3">
            <summary>Trend data</summary>
            <div className="table-responsive">
              <table className={`table mb-0 ${styles.table}`}>
                <thead>
                  <tr>
                    <th>{weekly ? "Week of" : "Business date"}</th>
                    <th>Net sales</th>
                    <th>52 weeks ago</th>
                    <th>Coverage</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((point) => (
                    <tr key={point.start}>
                      <th scope="row">{shortDate(point.start)}</th>
                      <td>
                        {point.netCents === null ? "—" : money(point.netCents)}
                      </td>
                      <td>
                        {point.priorNetCents === null
                          ? "—"
                          : money(point.priorNetCents)}
                      </td>
                      <td>
                        {point.reported} of {point.expected} store-days
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <p className="text-muted px-3 py-2 mb-0">
          No Plum sales available for this range.
        </p>
      )}
    </section>
  );
}

function ReportBody({
  report,
  grain,
}: {
  report: SalesReport;
  grain: SalesGrain;
}) {
  const [hourMode, setHourMode] = useState<"average" | "total">("average");
  const multiDay = grain === "hourly" && report.start !== report.end;
  const useAverage = multiDay && hourMode === "average";
  const { stores, series, totals, expected, reported, comparison } =
    reportFigures(report, grain, useAverage);
  if (!expected)
    return (
      <>
        <p className="text-muted" role="status">
          No eligible stores for this period.
        </p>
        {grain !== "hourly" && (
          <SalesHistory report={report} weekly={grain === "weekly"} />
        )}
      </>
    );
  const incomplete = reported < expected;
  const hourly = grain === "hourly";
  const wholeNumber = (value: number) => value.toLocaleString("en-US");
  const gross = report.days.reduce((sum, row) => sum + row.grossCents, 0);
  const metrics = [
    {
      label: "Net sales",
      amount: totals.netCents,
      format: money,
      prior: comparison?.priorCents,
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Transactions",
      amount: totals.checks,
      format: wholeNumber,
      prior: comparison?.priorChecks,
      icon: "ri-receipt-line",
    },
    {
      label: "Average check",
      amount: totals.checks ? totals.netCents / totals.checks : null,
      format: money,
      prior: comparison?.priorChecks
        ? comparison.priorCents / comparison.priorChecks
        : undefined,
      icon: "ri-bank-card-line",
    },
    ...(!hourly
      ? [
          {
            label: "Gross sales",
            amount: gross,
            format: money,
            prior: comparison?.priorGrossCents,
            icon: "ri-bar-chart-line",
          },
        ]
      : []),
  ];
  const max = Math.max(1, ...series.map((item) => Math.abs(item.netCents)));
  return (
    <>
      {incomplete && (
        <div className="alert alert-warning py-2 mb-3" role="status">
          {hourly
            ? `Plum hourly reports are available for ${reported} of ${expected} store-days.`
            : `Plum reported ${reported} of ${expected} store-days.`}
          {reported > 0 && " Totals include only those store-days."}
        </div>
      )}
      <div className={styles.metrics}>
        {metrics.map(({ label, amount, format, prior, icon }) => {
          const delta =
            amount !== null && prior !== undefined ? amount - prior : undefined;
          const subtitle = hourly
            ? undefined
            : prior === undefined || delta === undefined
              ? label === "Net sales"
                ? "Same weekdays last year unavailable"
                : undefined
              : `${format(prior)} a year ago · ${delta > 0 ? "+" : ""}${format(delta)} change`;
          return (
            <SummaryTile
              key={label}
              title={label}
              value={reported && amount !== null ? format(amount) : "—"}
              icon={<i aria-hidden="true" className={icon} />}
              iconBgColor="rgba(var(--primary-rgb), .12)"
              changePercent={
                prior && delta !== undefined
                  ? (100 * delta) / Math.abs(prior)
                  : undefined
              }
              changeLabel="vs 52 weeks ago"
              subtitle={subtitle}
            />
          );
        })}
      </div>
      {!hourly && <SalesHistory report={report} weekly={grain === "weekly"} />}
      {grain !== "daily" && (
        <section className="card custom-card mb-3">
          <div className="card-header">
            <h2 className="card-title mb-0">
              {hourly
                ? useAverage
                  ? "Average sales by hour"
                  : "Sales by hour"
                : "Sales by day"}
            </h2>
            {multiDay && (
              <select
                aria-label="Hourly metric"
                className="form-select form-select-sm w-auto ms-auto"
                value={hourMode}
                onChange={(e) =>
                  setHourMode(e.target.value as "average" | "total")
                }
              >
                <option value="average">Average per day</option>
                <option value="total">Period total</option>
              </select>
            )}
          </div>
          {useAverage && (
            <p className="text-muted px-3 pt-3 mb-0">
              Each interval averages dates when every selected store reported
              that interval.
            </p>
          )}
          <SalesPlot series={series} hourly={hourly} />
          <div className="table-responsive">
            <table className={`table table-hover mb-0 ${styles.table}`}>
              <thead>
                <tr>
                  <th>{hourly ? "Plum interval" : "Business date"}</th>
                  <th>Net sales</th>
                  <th>Transactions</th>
                  {hourly && <th>Coverage</th>}
                </tr>
              </thead>
              <tbody>
                {series.map((point) => (
                  <tr key={point.label}>
                    <th scope="row">
                      {hourly ? point.label : shortDate(point.label)}
                    </th>
                    <td>
                      {point.present ? (
                        <span className={styles.salesCell}>
                          <span aria-hidden="true" className={styles.track}>
                            <span
                              style={{
                                width:
                                  (Math.abs(point.netCents) / max) * 100 + "%",
                              }}
                            />
                          </span>
                          {money(point.netCents)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {point.present
                        ? point.checks.toLocaleString("en-US", {
                            maximumFractionDigits: 1,
                          })
                        : "—"}
                    </td>
                    {hourly && <td>{point.coverage}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="card custom-card mb-0">
        <div className="card-header">
          <h2 className="card-title mb-0">Sales by store</h2>
        </div>
        <div className="table-responsive">
          <table className={`table table-hover mb-0 ${styles.table}`}>
            <thead>
              <tr>
                <th>Store</th>
                <th>Net sales</th>
                {!hourly && <th>52 weeks ago</th>}
                <th>Transactions</th>
                <th>Coverage</th>
              </tr>
            </thead>
            <tbody>
              {stores.map(
                ({
                  store,
                  netCents,
                  checks,
                  reported,
                  expected,
                  comparison,
                }) => (
                  <tr key={store.id}>
                    <th scope="row">
                      {store.name}{" "}
                      <small className="text-muted">#{store.storeKey}</small>
                    </th>
                    <td>{reported ? money(netCents) : "—"}</td>
                    {!hourly && (
                      <td>{comparison ? money(comparison.priorCents) : "—"}</td>
                    )}
                    <td>{reported ? checks.toLocaleString("en-US") : "—"}</td>
                    <td>
                      {expected === 1
                        ? reported
                          ? "Available"
                          : "Missing"
                        : `${reported} of ${expected} days`}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export default function MooyahSalesReport({
  grain,
  brands,
  onBrandChange,
}: SalesBrandControls & { grain: SalesGrain }) {
  const [date, setDate] = useState("");
  const [storeId, setStoreId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [period, setPeriod] = useState<HourlyPeriod>("DAY");
  const [weekday, setWeekday] = useState("");
  const [stores, setStores] = useState<SalesReport["stores"]>([]);
  const [result, setResult] = useState<{
    key: string;
    report?: SalesReport;
    error?: string;
  }>();
  const key = JSON.stringify([grain, date, storeId, attempt, period, weekday]);
  useEffect(() => {
    const controller = new AbortController();
    fetchSalesReport(grain, date, storeId, controller.signal, period, weekday)
      .then((report) => {
        if (controller.signal.aborted) return;
        setStores(report.stores);
        setResult({ key, report });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        )
          setStores([]);
        setResult({
          key,
          error:
            error instanceof ApiError && error.status === 403
              ? "You do not have access to these sales."
              : "Could not load MOOYAH sales.",
        });
      });
    return () => controller.abort();
  }, [grain, date, storeId, period, weekday, key]);
  const { report, error } = result?.key === key ? result : {};
  const title = titles[grain];
  return (
    <main>
      <Seo title={title} />
      <header className="d-flex align-items-end justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-3">
        <div>
          <nav className="text-muted fs-13 mb-1" aria-label="Breadcrumb">
            <Link href="/app/analytics">Analytics</Link> / MOOYAH
          </nav>
          <h1 className="page-title fw-semibold fs-20 mb-1">{title}</h1>
          {report && (
            <p className="text-muted mb-0">
              {shortDate(report.start)}
              {report.start !== report.end && ` – ${shortDate(report.end)}`}
            </p>
          )}
        </div>
        <div className={styles.filters}>
          {brands.length > 1 && (
            <label>
              Brand
              <select
                aria-label="Brand"
                value="mooyah"
                className="form-select form-select-sm"
                onChange={(e) => {
                  if (isAnalyticsBrand(e.target.value))
                    onBrandChange(e.target.value);
                }}
              >
                {brands.map((b) => (
                  <option key={b} value={b}>
                    {analyticsBrandLabel(b)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Store
            <select
              className="form-select form-select-sm"
              aria-label="Store"
              value={storeId}
              onChange={(e) => {
                if (!date && report) setDate(report.date);
                setStoreId(e.target.value);
              }}
            >
              <option value="">All stores</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name} (#{store.storeKey})
                </option>
              ))}
            </select>
          </label>
          {grain === "hourly" && (
            <>
              <label>
                Period
                <select
                  aria-label="Period"
                  className="form-select form-select-sm"
                  value={period}
                  onChange={(e) => {
                    setPeriod(e.target.value as HourlyPeriod);
                    setWeekday("");
                  }}
                >
                  <option value="DAY">Single day</option>
                  <option value="WTD">This week</option>
                  <option value="4W">Last 4 weeks</option>
                </select>
              </label>
              {period !== "DAY" && (
                <label>
                  Weekday
                  <select
                    aria-label="Weekday"
                    className="form-select form-select-sm"
                    value={weekday}
                    onChange={(e) => setWeekday(e.target.value)}
                  >
                    <option value="">Every day</option>
                    {[
                      "Sunday",
                      "Monday",
                      "Tuesday",
                      "Wednesday",
                      "Thursday",
                      "Friday",
                      "Saturday",
                    ].map((day, i) => (
                      <option key={day} value={i}>
                        {day}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <label>
            {grain === "weekly"
              ? "Week through"
              : period !== "DAY"
                ? "Through date"
                : "Business date"}
            <input
              type="date"
              className="form-control form-control-sm"
              value={date || report?.date || ""}
              onChange={(e) => {
                if (e.target.validity.valid) setDate(e.target.value);
              }}
            />
          </label>
        </div>
      </header>
      {error ? (
        <div role="alert" className="alert alert-danger">
          {error}{" "}
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary ms-1"
            onClick={() => setAttempt((i) => i + 1)}
          >
            Retry
          </button>
        </div>
      ) : report ? (
        <ReportBody grain={grain} report={report} />
      ) : (
        <p className="text-muted" role="status">
          Loading {title.toLowerCase()}…
        </p>
      )}
    </main>
  );
}
