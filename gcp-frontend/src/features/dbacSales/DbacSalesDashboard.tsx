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
import { Delta } from "./MetricChange";
import { Skeleton } from "./LoadingSkeleton";
import base from "./DbacSalesDashboard.module.css";
import styles from "./WorkbookDashboard.module.css";

const channels = ["wholesale", "fh_roasted", "cpg"] as const;

export function DbacSalesDashboard() {
  const { checking } = useRequireAnalyticsModule("dbac-sales");
  const [tab, setTab] = useState<"overview" | "review">("overview");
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
      dateBasis: "invoice" as const,
      invoiceValues: true,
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
  }, [checking, period, retry]);

  const [flagsError, setFlagsError] = useState("");
  useEffect(() => {
    if (checking || !year) return;
    const controller = new AbortController();
    setFlags(null);
    setFlagsError("");
    getWorkbookExclusions(year, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setFlags(body);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setFlagsError(e.message);
      });
    return () => controller.abort();
  }, [checking, year, retry]);

  const rows = channels.map((channel) =>
    data?.channels?.find((c) => c.channel === channel),
  );
  const total = data
    ? sumKnownValues(rows.map((row) => displaySales(row, true, true)))
    : null;
  const previous = data
    ? sumKnownValues(rows.map((row) => displaySales(row, true, true, true)))
    : null;
  const periodFlags = flags?.periods.find((p) => p.key === periodKey)?.orders
    .length;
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
                  </option>
                ))}
            </select>
          </label>
        </div>
      </div>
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
          <>
            <section className={styles.total} aria-label="Invoice total">
              <p>
                Total invoice sales ·{" "}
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
                  Invoice amounts need reconciliation.
                </p>
              )}
            </section>
            <section
              className={styles.channels}
              aria-label="Invoice sales by channel"
            >
              {channels.map((channel, index) => (
                <article key={channel} data-channel={channel}>
                  <h2>{CHANNEL_LABELS[channel]}</h2>
                  {loading ? (
                    <>
                      <Skeleton width={180} height={38} />
                      <Skeleton width={120} height={18} />
                    </>
                  ) : (
                    <>
                      <strong>
                        {formatMoney(
                          displaySales(rows[index], true, true),
                          data?.currency ?? "USD",
                        )}
                      </strong>
                      <div>
                        <Delta
                          value={displaySales(rows[index], true, true)}
                          previous={displaySales(rows[index], true, true, true)}
                        />
                        <span className={styles.ly}> vs. LY</span>
                      </div>
                      {displaySales(rows[index], true, true) === null && (
                        <small>Invoice amounts need reconciliation</small>
                      )}
                    </>
                  )}
                </article>
              ))}
            </section>
            <button
              className={styles.flagLink}
              onClick={() => {
                setOpenPeriod(periodKey);
                setTab("review");
              }}
            >
              <span className={styles.flagDot} aria-hidden="true" />
              {periodFlags === undefined
                ? "View excluded orders"
                : `${periodFlags} excluded order${periodFlags === 1 ? "" : "s"} in P${period?.number}`}
              <span aria-hidden="true"> →</span>
            </button>
            <p className={styles.footnote}>
              Invoice values including freight · Wholesale, FH Roasted & CPG
            </p>
          </>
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
                    <span>{group.orders.length} excluded</span>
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
                              from P{group.number}.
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
