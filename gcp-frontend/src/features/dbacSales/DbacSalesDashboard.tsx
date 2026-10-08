import { Fragment, useEffect, useState } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import {
  getDbacSales,
  getFiscalCalendar,
  getWorkbookExclusions,
  type WorkbookExclusions,
} from "./api";
import type { FiscalCalendar } from "./fiscalPeriods";
import type { DbacSalesResponse, BusinessChannel } from "./types";
import { CHANNEL_LABELS } from "./channelMapping";
import { formatDate, PAYMENT_OPTIONS, salesQuery } from "./utils";
import { SalesOverview } from "./SalesOverview";
import { OrderPricing } from "./OrderPricing";
import { OrdersDrawer } from "./OrdersDrawer";
import { Skeleton } from "./LoadingSkeleton";
import base from "./DbacSalesDashboard.module.css";
import styles from "./WorkbookDashboard.module.css";

const channels = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
  "unclassified",
] as const;

export function DbacSalesDashboard() {
  const { checking } = useRequireAnalyticsModule("dbac-sales");
  const [tab, setTab] = useState<"overview" | "review" | "prices">("overview");
  const [pricingFocus, setPricingFocus] = useState<{
    filter: "all" | "missing";
    orderId?: string;
    channel: BusinessChannel | "all";
  }>({ filter: "all", channel: "all" });
  const [pricePeriod, setPricePeriod] = useState<{
    start: string;
    end: string;
    key: string;
    year: number;
    number: number;
  } | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<
    "all" | (typeof channels)[number]
  >("all");
  const [orderChannel, setOrderChannel] = useState<
    "all" | BusinessChannel | null
  >(null);
  const [reviewYear, setReviewYear] = useState<number | "all">("all");
  const [orderScope, setOrderScope] = useState<"period" | "workbook">("period");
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
        // Start on the latest completed fiscal period.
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
      dateBasis: "sales" as const,
      invoiceValues: false,
      workbookHistory: true,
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
    if (checking) return;
    const controller = new AbortController();
    setFlags(null);
    setFlagsError("");
    getWorkbookExclusions("all", controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setFlags(body);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setFlagsError(e.message);
      });
    return () => controller.abort();
  }, [checking, retry]);

  const periodFlags = flags?.periods.find((p) => p.key === periodKey)?.orders
    .length;
  const priorPeriodFlags = flags?.periods.find(
    (p) => p.year === (year ?? 0) - 1 && p.number === period?.number,
  )?.orders.length;
  const selectPeriod = (key: string) => {
    setPeriodKey(key);
    setOpenPeriod(key);
  };

  const reviewYears = [
    ...new Set(flags?.periods.map((p) => p.year) ?? []),
  ].sort((a, b) => b - a);
  const reviewPeriods = (flags?.periods ?? [])
    .filter((p) => reviewYear === "all" || p.year === reviewYear)
    .sort((a, b) => b.year - a.year || a.number - b.number);
  const scopedPeriods = (flags?.periods ?? [])
    .filter((p) => reviewYear === "all" || p.year === reviewYear)
    .sort((a, b) => a.start.localeCompare(b.start));
  const reviewStart =
    flags && scopedPeriods.length
      ? [flags.coverage.start, scopedPeriods[0].start].sort().at(-1)!
      : flags?.coverage.start;
  const reviewEnd =
    flags && scopedPeriods.length
      ? [
          flags.coverage.end,
          scopedPeriods[scopedPeriods.length - 1].end,
        ].sort()[0]
      : flags?.coverage.end;
  const openReview = (key?: string) => {
    setReviewYear("all");
    if (key) setOpenPeriod(key);
    setTab("review");
  };
  const openPricing = (
    options: { comparison?: boolean; missing?: boolean; orderId?: string } = {},
  ) => {
    const target = options.comparison
      ? calendar?.periods.find(
          (p) => p.year === year! - 1 && p.number === period?.number,
        )
      : period;
    if (!target) return;
    setPricePeriod(target);
    setPricingFocus({
      filter: options.missing ? "missing" : "all",
      orderId: options.orderId,
      channel: options.missing
        ? "fh_roasted"
        : options.orderId
          ? "all"
          : selectedChannel,
    });
    setOrderChannel(null);
    setTab("prices");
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
          {tab === "overview" && (
            <>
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
                        {flags?.periods.find((group) => group.key === p.key)
                          ?.orders.length
                          ? " · ⚑"
                          : ""}
                      </option>
                    ))}
                </select>
              </label>
            </>
          )}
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
            aria-current={tab === "prices" ? "page" : undefined}
            disabled={!period}
            onClick={() => openPricing()}
          >
            Order pricing
          </button>
          <button
            aria-current={tab === "review" ? "page" : undefined}
            onClick={() => openReview(periodKey)}
          >
            Unclassified{flags ? <span>{flags.total} flags</span> : null}
          </button>
        </nav>
        {tab === "overview" && (
          <div className={styles.periodFlags} aria-label="Period flags">
            {flagsError ? (
              <button
                className={styles.flagBadge}
                onClick={() => setRetry((n) => n + 1)}
              >
                Flags unavailable · Retry
              </button>
            ) : (
              <>
                {!!periodFlags && (
                  <button
                    className={styles.flagBadge}
                    title={`${periodFlags} orders absent from the workbook and excluded from FY${year} P${period?.number} sales. View orders.`}
                    onClick={() => {
                      openReview(periodKey);
                    }}
                  >
                    <span aria-hidden="true">⚑</span> P{period?.number}{" "}
                    <strong>{periodFlags} flags</strong>
                    <span aria-hidden="true">→</span>
                  </button>
                )}
                {!!priorPeriodFlags && (
                  <button
                    className={styles.flagBadge}
                    title={`${priorPeriodFlags} orders absent from the workbook and excluded from FY${year! - 1} P${period?.number} sales. View orders.`}
                    onClick={() => {
                      const prior = calendar?.periods.find(
                        (p) =>
                          p.year === year! - 1 && p.number === period?.number,
                      );
                      if (prior) {
                        openReview(prior.key);
                      }
                    }}
                  >
                    <span aria-hidden="true">⚑</span> Last year{" "}
                    <strong>{priorPeriodFlags} flags</strong>
                    <span aria-hidden="true">→</span>
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
      <main
        id="dbac-panel"
        aria-busy={
          tab === "overview"
            ? loading
            : tab === "review"
              ? !flags && !flagsError
              : false
        }
      >
        {error && (
          <div role="alert" className={styles.error}>
            {error}{" "}
            <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
          </div>
        )}
        {tab === "overview" && (
          <SalesOverview
            key={periodKey}
            data={data}
            loading={loading}
            selected={selectedChannel}
            onSelect={setSelectedChannel}
            onOrders={(channel) => {
              setOrderScope("period");
              setOrderChannel(channel);
            }}
            onReview={() => openReview(periodKey)}
            onMissingPrices={(comparison = false) =>
              openPricing({ comparison, missing: true })
            }
            onPricing={() => openPricing()}
            flags={periodFlags ?? 0}
            periodLabel={period ? `FY${period.year} · P${period.number}` : ""}
          />
        )}
        {tab === "prices" && pricePeriod && (
          <OrderPricing
            key={`${pricePeriod.key}:${pricingFocus.filter}:${pricingFocus.channel}:${pricingFocus.orderId ?? ""}`}
            filters={{
              start: pricePeriod.start,
              end: pricePeriod.end,
              fiscalPeriod: pricePeriod.key,
              dateBasis: "sales",
              workbookHistory: true,
              comparison: "yoy",
              source: "all",
              payments: [...PAYMENT_OPTIONS],
            }}
            periodLabel={`FY${pricePeriod.year} · P${pricePeriod.number}`}
            initialFilter={pricingFocus.filter}
            initialOrderId={pricingFocus.orderId}
            initialChannel={pricingFocus.channel}
            onBack={() => setTab("overview")}
            onSaved={() => setRetry((n) => n + 1)}
          />
        )}
        {tab === "review" && (
          <section
            className={styles.review}
            aria-label="Workbook differences by fiscal period"
          >
            <div className={styles.reviewHeading}>
              <h2>Unclassified</h2>
              <label className={styles.reviewYear}>
                Year{" "}
                <select
                  aria-label="Review year"
                  value={reviewYear}
                  onChange={(e) =>
                    setReviewYear(
                      e.target.value === "all" ? "all" : Number(e.target.value),
                    )
                  }
                >
                  <option value="all">All workbook years</option>
                  {reviewYears.map((y) => (
                    <option key={y} value={y}>
                      FY{y}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={styles.flagBadge}
                disabled={!data || !flags || !reviewStart || !reviewEnd}
                onClick={() => {
                  setOrderScope("workbook");
                  setOrderChannel("unclassified");
                }}
              >
                View unclassified orders →
              </button>
            </div>
            <p>
              {reviewStart && reviewEnd
                ? `${formatDate(reviewStart)} – ${formatDate(reviewEnd)} · Workbook review only`
                : "Loading workbook coverage…"}
            </p>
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
              reviewPeriods.map((group, index) => (
                <Fragment key={group.key}>
                  {(index === 0 ||
                    reviewPeriods[index - 1].year !== group.year) && (
                    <h3 className={styles.reviewYearTitle}>FY{group.year}</h3>
                  )}
                  <details
                    key={group.key}
                    open={openPeriod === group.key}
                    className={styles.period}
                  >
                    <summary
                      onClick={(e) => {
                        e.preventDefault();
                        setOpenPeriod(
                          openPeriod === group.key ? "" : group.key,
                        );
                      }}
                    >
                      <strong>P{group.number}</strong>
                      <span>
                        {group.orders.length ? "⚑ " : ""}
                        {group.orders.length} missing from workbook
                      </span>
                      <small>
                        {formatDate(
                          group.start < flags.coverage.start
                            ? flags.coverage.start
                            : group.start,
                        )}{" "}
                        –{" "}
                        {formatDate(
                          group.end > flags.coverage.end
                            ? flags.coverage.end
                            : group.end,
                        )}
                      </small>
                    </summary>
                    {group.orders.length === 0 ? (
                      <p className={styles.empty}>
                        No known workbook differences in P{group.number}.
                      </p>
                    ) : (
                      <ul>
                        {group.orders.map((order) => (
                          <li key={order.id}>
                            <span
                              className={styles.flagDot}
                              aria-hidden="true"
                            />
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
                                by <strong>{order.customer}</strong> is absent
                                from the workbook for P{group.number}. It is
                                excluded from sales.
                              </p>
                              <small>
                                {
                                  CHANNEL_LABELS[
                                    order.channel as keyof typeof CHANNEL_LABELS
                                  ]
                                }{" "}
                                · Customer ID{" "}
                                {order.customerId.split("/").at(-1)}
                              </small>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                </Fragment>
              ))
            )}
          </section>
        )}
      </main>
      {orderChannel !== null && data && (
        <OrdersDrawer
          key={`${orderScope}:${reviewYear}:${periodKey}:${orderChannel}`}
          filters={{
            ...data.filters,
            businessChannel: orderChannel,
            ...(orderScope === "workbook" && reviewStart && reviewEnd
              ? { start: reviewStart, end: reviewEnd, fiscalPeriod: undefined }
              : {}),
          }}
          shopDomain={data.shopDomain}
          financialBasis={data.financialBasis}
          onPricingOrder={
            orderScope === "period"
              ? (orderId) => openPricing({ orderId })
              : undefined
          }
          onClose={() => setOrderChannel(null)}
        />
      )}
    </div>
  );
}
