import { useEffect, useState } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import {
  getDbacSales,
  getFiscalCalendar,
  getWorkbookExclusions,
  type WorkbookExclusions,
} from "./api";
import type { FiscalCalendar } from "./fiscalPeriods";
import type { DbacSalesResponse } from "./types";
import { CHANNEL_LABELS } from "./channelMapping";
import { formatMoney, formatDate, PAYMENT_OPTIONS, salesQuery } from "./utils";
import { displaySales } from "./freightPresentation";
import { sumKnownValues } from "./financialPresentation";
import { TrendChart } from "./Charts";
import { Delta } from "./MetricChange";
import { Skeleton } from "./LoadingSkeleton";
import base from "./DbacSalesDashboard.module.css";
import styles from "./WorkbookDashboard.module.css";

const channels = ["wholesale", "fh_roasted", "cpg"] as const;

export function DbacSalesDashboard() {
  const { checking } = useRequireAnalyticsModule("dbac-sales");
  const [tab, setTab] = useState<"overview" | "review">("overview");
  const [invoiceMode, setInvoiceMode] = useState(true);
  const [selectedChannel, setSelectedChannel] = useState<
    "all" | (typeof channels)[number]
  >("all");
  const [comparisonFlags, setComparisonFlags] =
    useState<WorkbookExclusions | null>(null);
  const [calendar, setCalendar] = useState<FiscalCalendar | null>(null);
  const [periodKey, setPeriodKey] = useState("");
  const [data, setData] = useState<DbacSalesResponse | null>(null);
  const [flags, setFlags] = useState<WorkbookExclusions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [openPeriod, setOpenPeriod] = useState("");
  const period = calendar?.periods.find((p) => p.key === periodKey);
  const year = period?.year;
  const years = [...new Set(calendar?.periods.map((p) => p.year) ?? [])].sort(
    (a, b) => b - a,
  );

  useEffect(() => {
    if (checking) return;
    const controller = new AbortController();
    setError("");
    getFiscalCalendar(controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        setCalendar(body);
        // Start on the latest completed period; incomplete current-period invoices
        // should not silently become the first historical reconciliation view.
        const chosen =
          body.periods.filter((p) => p.end < body.today).at(-1) ??
          body.periods.find(
            (p) => p.start <= body.today && p.end >= body.today,
          );
        if (!chosen) throw new Error("Fiscal calendar is unavailable.");
        setPeriodKey((previous) => previous || chosen.key);
        setOpenPeriod(chosen.key);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [checking, retry]);

  useEffect(() => {
    if (checking || !period) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    const filters = {
      start: period.start,
      end: period.end,
      fiscalPeriod: period.key,
      dateBasis: invoiceMode ? ("invoice" as const) : ("sales" as const),
      invoiceValues: invoiceMode,
      comparison: "yoy" as const,
      source: "all" as const,
      payments: [...PAYMENT_OPTIONS],
    };
    getDbacSales(filters, controller.signal)
      .then((body) => {
        if (
          !controller.signal.aborted &&
          salesQuery(body.filters).toString() === salesQuery(filters).toString()
        )
          setData(body);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [checking, period, retry, invoiceMode]);

  const [flagsError, setFlagsError] = useState("");
  useEffect(() => {
    if (checking || !year) return;
    const controller = new AbortController();
    setFlags(null);
    setComparisonFlags(null);
    setFlagsError("");
    Promise.all([
      getWorkbookExclusions(year, controller.signal),
      calendar?.periods.some((p) => p.year === year - 1)
        ? getWorkbookExclusions(year - 1, controller.signal)
        : Promise.resolve(null),
    ])
      .then(([body, previous]) => {
        if (!controller.signal.aborted) {
          setFlags(body);
          setComparisonFlags(previous);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setFlagsError(e.message);
      });
    return () => controller.abort();
  }, [checking, year, retry, calendar]);

  const rows = channels.map((channel) =>
    data?.channels?.find((c) => c.channel === channel),
  );
  const selectedRows = rows.filter(
    (row, index) =>
      selectedChannel === "all" || channels[index] === selectedChannel,
  );
  const missingInvoiceAmounts = selectedRows.reduce(
    (n, row) => n + (row?.missingInvoiceOrders ?? 0),
    0,
  );
  const missingFreightAmounts = selectedRows.reduce(
    (n, row) => n + (row?.missingFreightOrders ?? 0),
    0,
  );
  const invoiceGap = [
    missingInvoiceAmounts
      ? `${missingInvoiceAmounts} orders missing invoice merchandise amounts`
      : "",
    missingFreightAmounts
      ? `${missingFreightAmounts} orders missing invoice freight`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const total = data
    ? sumKnownValues(
        selectedRows.map((row) => displaySales(row, true, invoiceMode)),
      )
    : null;
  const previous = data
    ? sumKnownValues(
        selectedRows.map((row) => displaySales(row, true, invoiceMode, true)),
      )
    : null;
  const periodFlags = flags?.periods.find((p) => p.key === periodKey)?.orders
    .length;
  const priorPeriodFlags = comparisonFlags?.periods.find(
    (p) => p.number === period?.number,
  )?.orders.length;
  const points =
    data?.series.map((point) => {
      const entries = selectedRows.map((row) =>
        row?.series.find((p) => p.date === point.date),
      );
      return {
        date: point.date,
        comparisonDate: point.comparisonDate,
        value: sumKnownValues(
          entries.map((p) => displaySales(p, true, invoiceMode)),
        ),
        comparison: sumKnownValues(
          entries.map((p) => displaySales(p, true, invoiceMode, true)),
        ),
      };
    }) ?? [];
  const selectPeriod = (key: string) => {
    setPeriodKey(key);
    setOpenPeriod(key);
  };

  return (
    <div className={`${base.dashboard} ${styles.page}`}>
      <div className={styles.heading}>
        <h1>Shopify Sales</h1>
        <div className={styles.controls}>
          <label>
            <span>Brand</span>
            <select aria-label="Brand" value="dunn_brothers" disabled>
              <option value="dunn_brothers">Dunn Brothers</option>
            </select>
          </label>
          <label>
            <span>Year</span>
            <select
              aria-label="Fiscal year"
              disabled={!calendar}
              value={year ?? ""}
              onChange={(e) => {
                const options = calendar!.periods.filter(
                  (p) => p.year === Number(e.target.value),
                );
                const next =
                  options.find((p) => p.number === period?.number) ??
                  options[0];
                if (next) selectPeriod(next.key);
              }}
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  FY{y}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Period</span>
            <select
              aria-label="Fiscal period"
              disabled={!period}
              value={periodKey}
              onChange={(e) => selectPeriod(e.target.value)}
            >
              {calendar?.periods
                .filter((p) => p.year === year)
                .map((p) => (
                  <option key={p.key} value={p.key}>
                    P{p.number}
                    {flags?.periods.find((group) => group.key === p.key)?.orders
                      .length
                      ? " · ⚑"
                      : ""}
                  </option>
                ))}
            </select>
          </label>
        </div>
      </div>
      <div className={styles.toolbar}>
        <nav className={styles.tabs} aria-label="Shopify sales views">
          <button
            aria-current={tab === "overview" ? "page" : undefined}
            onClick={() => setTab("overview")}
          >
            Overview
          </button>
          <button
            aria-current={tab === "review" ? "page" : undefined}
            onClick={() => setTab("review")}
          >
            Needs review{flags ? <span>{flags.total}</span> : null}
          </button>
        </nav>
        <div
          className={styles.modeSwitch}
          role="group"
          aria-label="Sales basis"
        >
          <button
            aria-pressed={invoiceMode}
            onClick={() => setInvoiceMode(true)}
          >
            Invoice dates
          </button>
          <button
            aria-pressed={!invoiceMode}
            onClick={() => setInvoiceMode(false)}
          >
            Actual sales
          </button>
        </div>
      </div>
      <main
        id="dbac-panel"
        aria-busy={tab === "overview" ? loading : !flags && !flagsError}
      >
        {error && (
          <div role="alert" className={styles.error}>
            {error}{" "}
            <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
          </div>
        )}
        {tab === "overview" && (
          <div className={styles.overview}>
            <section className={styles.total} aria-label="Sales total">
              <p>
                {selectedChannel === "all"
                  ? "Total"
                  : CHANNEL_LABELS[selectedChannel]}{" "}
                {invoiceMode ? "invoice sales" : "sales"} ·{" "}
                {period ? `FY${period.year} · P${period.number}` : ""}
              </p>
              {loading ? (
                <Skeleton width="min(400px, 80vw)" height={80} />
              ) : (
                <strong>{formatMoney(total, data?.currency ?? "USD")}</strong>
              )}
              {loading ? (
                <Skeleton width={240} height={20} />
              ) : (
                <div className={styles.comparison}>
                  <Delta value={total} previous={previous} />
                  <span>vs. same period last year</span>
                </div>
              )}
              {period && (
                <small>
                  {formatDate(period.start)} – {formatDate(period.end)}
                </small>
              )}
              {!loading && total === null && !error && (
                <p className={styles.warning}>
                  {invoiceMode
                    ? invoiceGap || "Invoice amounts need reconciliation."
                    : "Sales history is incomplete."}
                </p>
              )}
              {loading ? (
                <Skeleton width="100%" height={280} />
              ) : (
                <TrendChart
                  key={`${periodKey}:${invoiceMode}:${selectedChannel}`}
                  points={points}
                  currency={data?.currency ?? "USD"}
                  label="Sales over the fiscal period"
                  comparisonLabel="Same period last year"
                  emptyMessage={
                    total === null
                      ? invoiceMode
                        ? "Invoice total and trend unavailable until missing amounts are supplied. View Actual sales for Shopify values."
                        : "Sales history is incomplete for this period."
                      : undefined
                  }
                  variant="overview"
                  direction={
                    total == null || previous == null
                      ? "flat"
                      : total < previous
                        ? "down"
                        : "up"
                  }
                />
              )}
            </section>
            <section className={styles.channels} aria-label="Sales by channel">
              <div className={styles.railHeading}>
                <h2>Channels</h2>
                <button
                  aria-pressed={selectedChannel === "all"}
                  onClick={() => setSelectedChannel("all")}
                >
                  All
                </button>
              </div>
              {channels.map((channel, index) => (
                <article key={channel} data-channel={channel}>
                  <button
                    className={styles.channelSelect}
                    aria-pressed={selectedChannel === channel}
                    onClick={() => setSelectedChannel(channel)}
                  >
                    {CHANNEL_LABELS[channel]}
                  </button>
                  {loading ? (
                    <>
                      <Skeleton width={180} height={38} />
                      <Skeleton width={120} height={18} />
                    </>
                  ) : (
                    <>
                      <strong>
                        {formatMoney(
                          displaySales(rows[index], true, invoiceMode),
                          data?.currency ?? "USD",
                        )}
                      </strong>
                      <div>
                        <Delta
                          value={displaySales(rows[index], true, invoiceMode)}
                          previous={displaySales(
                            rows[index],
                            true,
                            invoiceMode,
                            true,
                          )}
                        />
                        <span className={styles.ly}> vs. LY</span>
                      </div>
                      {displaySales(rows[index], true, invoiceMode) ===
                        null && (
                        <small>
                          {invoiceMode
                            ? "Invoice amounts need reconciliation"
                            : "Sales history incomplete"}
                        </small>
                      )}
                    </>
                  )}
                </article>
              ))}
            </section>
            <div className={styles.periodStatus}>
              {flagsError ? (
                <p role="alert" className={styles.warning}>
                  Period flags unavailable.{" "}
                  <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
                </p>
              ) : periodFlags || priorPeriodFlags ? (
                <button
                  className={styles.flagLink}
                  onClick={() => {
                    if (!periodFlags && priorPeriodFlags) {
                      const prior = calendar?.periods.find(
                        (p) =>
                          p.year === year! - 1 && p.number === period?.number,
                      );
                      if (prior) selectPeriod(prior.key);
                    } else setOpenPeriod(periodKey);
                    setTab("review");
                  }}
                >
                  <span className={styles.flagDot} aria-hidden="true" />P
                  {period?.number}: {periodFlags ?? 0} orders missing from
                  workbook
                  {priorPeriodFlags ? ` · ${priorPeriodFlags} last year` : ""}
                  <span aria-hidden="true"> →</span>
                </button>
              ) : null}
              <p className={styles.footnote}>
                {invoiceMode
                  ? "Invoice values including freight"
                  : "Recorded Shopify sales including shipping · workbook exclusions included"}{" "}
                · Wholesale, FH Roasted & CPG
              </p>
            </div>
          </div>
        )}
        {tab === "review" && (
          <section
            className={styles.review}
            aria-label="Excluded orders by fiscal period"
          >
            <h2>Excluded orders · FY{year}</h2>
            <p>Known customers with orders absent from the workbook.</p>
            {flagsError ? (
              <div role="alert" className={styles.error}>
                {flagsError}{" "}
                <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
              </div>
            ) : !flags ? (
              <>
                {[1, 2, 3].map((n) => (
                  <div className={styles.flagLoading} key={n}>
                    <Skeleton width="100%" height={54} />
                  </div>
                ))}
              </>
            ) : (
              flags.periods.map((group) => (
                <details
                  key={group.key}
                  open={openPeriod === group.key}
                  className={styles.period}
                >
                  <summary
                    onClick={(e) => {
                      e.preventDefault();
                      setOpenPeriod(openPeriod === group.key ? "" : group.key);
                    }}
                  >
                    <strong>P{group.number}</strong>
                    <span>
                      {group.orders.length ? "⚑ " : ""}
                      {group.orders.length} missing from workbook
                    </span>
                    <small>
                      {formatDate(group.start)} – {formatDate(group.end)}
                    </small>
                  </summary>
                  {group.orders.length === 0 ? (
                    <p className={styles.empty}>
                      No excluded orders in P{group.number}.
                    </p>
                  ) : (
                    <ul>
                      {group.orders.map((order) => (
                        <li key={order.id}>
                          <span className={styles.flagDot} aria-hidden="true" />
                          <div>
                            <p>
                              Order{" "}
                              <a
                                href={`https://admin.shopify.com/store/dunn-brothers-coffee/orders/${order.id}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {order.number}
                              </a>{" "}
                              by <strong>{order.customer}</strong> is excluded
                              from P{group.number} invoice totals.
                            </p>
                            <small>
                              {
                                CHANNEL_LABELS[
                                  order.channel as keyof typeof CHANNEL_LABELS
                                ]
                              }{" "}
                              · Customer ID {order.customerId.split("/").at(-1)}
                            </small>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              ))
            )}
          </section>
        )}
      </main>
    </div>
  );
}
