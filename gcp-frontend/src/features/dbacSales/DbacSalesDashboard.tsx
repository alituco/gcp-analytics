import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { getDbacSales, getFiscalCalendar, getWorkbookExclusions } from "./api";
import type { BusinessChannel } from "./types";
import { CHANNEL_LABELS, type ChannelAccount } from "./channelMapping";
import { formatDate, PAYMENT_OPTIONS, salesQuery } from "./utils";
import { SalesOverview } from "./SalesOverview";
import { ItemPerformance } from "./ItemPerformance";
import { OrderPricing } from "./OrderPricing";
import { OrdersDrawer } from "./OrdersDrawer";
import { WorkbookOrderReview } from "./WorkbookOrderReview";
import { Customers } from "./Customers";
import { Companies } from "./Companies";
import { OngoingReview } from "./OngoingReview";
import { ongoingReviewApi } from "./ongoingReviewApi";
import { Skeleton } from "./LoadingSkeleton";
import {
  DashboardSessionProvider,
  useDashboardResource,
  useDashboardSession,
} from "./dashboardSession";
import base from "./DbacSalesDashboard.module.css";
import styles from "./WorkbookDashboard.module.css";

const channels = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
  "unclassified",
] as const;

type ManagementView = "review" | "prices" | "customers" | "companies";

export function DbacSalesDashboard() {
  return (
    <DashboardSessionProvider>
      <DashboardContent />
    </DashboardSessionProvider>
  );
}

function DashboardContent() {
  const cache = useDashboardSession();
  const { checking } = useRequireAnalyticsModule("dbac-sales");
  const [tab, setTab] = useState<"overview" | "items" | ManagementView>(
    "overview",
  );
  const lastManagementView = useRef<ManagementView>("review");
  const managing = tab !== "overview" && tab !== "items";
  const [reviewSection, setReviewSection] = useState<"historical" | "ongoing">(
    "ongoing",
  );
  const [customerLookup, setCustomerLookup] = useState<string | undefined>();
  const [linkingCompany, setLinkingCompany] = useState<ChannelAccount | null>(
    null,
  );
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
  const [reviewOrderId, setReviewOrderId] = useState<string | null>(null);
  const [reviewStatus, setReviewStatus] = useState<"pending" | "resolved">(
    "pending",
  );
  const [reviewPeriodKeys, setReviewPeriodKeys] = useState<string[] | null>(
    null,
  );
  const [closedReviewPeriods, setClosedReviewPeriods] = useState<string[]>([]);
  const [reviewYear, setReviewYear] = useState<number | "all">("all");
  const [periodKey, setPeriodKey] = useState("");
  const [openPeriod, setOpenPeriod] = useState("");
  const calendarResource = useDashboardResource("calendar", getFiscalCalendar, {
    enabled: !checking,
    ttl: Infinity,
  });
  const calendar = calendarResource.data;
  const period = calendar?.periods.find((p) => p.key === periodKey);
  const year = period?.year;
  const years = [...new Set(calendar?.periods.map((p) => p.year) ?? [])].sort(
    (a, b) => b - a,
  );

  useEffect(() => {
    if (tab !== "overview" && tab !== "items") lastManagementView.current = tab;
  }, [tab]);

  const ongoingResource = useDashboardResource(
    "ongoing-review",
    ongoingReviewApi.list,
    { enabled: !checking },
  );
  const ongoingPending = ongoingResource.data?.pendingCount ?? null;
  const flagsResource = useDashboardResource(
    "workbook-flags",
    (signal) => getWorkbookExclusions("all", signal),
    { enabled: !checking },
  );
  const flags = flagsResource.data;
  const flagsError = flagsResource.error;

  useEffect(() => {
    if (!calendar) return;
    const chosen =
      calendar.periods.filter((p) => p.end < calendar.today).at(-1) ??
      calendar.periods.find(
        (p) => p.start <= calendar.today && p.end >= calendar.today,
      );
    if (chosen) {
      setPeriodKey((previous) => previous || chosen.key);
      setOpenPeriod((previous) => previous || chosen.key);
    }
  }, [calendar]);

  const start = period?.start ?? "";
  const end = period?.end ?? "";
  const fiscalPeriod = period?.key;
  const filters = useMemo(
    () => ({
      start,
      end,
      fiscalPeriod,
      dateBasis: "sales" as const,
      invoiceValues: false,
      workbookHistory: true,
      comparison: "yoy" as const,
      source: "all" as const,
      payments: [...PAYMENT_OPTIONS],
    }),
    [start, end, fiscalPeriod],
  );
  const salesKey = `sales:${salesQuery(filters)}`;
  const loadSales = useCallback(
    async (signal: AbortSignal) => {
      const body = await getDbacSales(filters, signal);
      if (
        salesQuery(body.filters).toString() !== salesQuery(filters).toString()
      )
        throw new Error(
          "Sales data did not match the selected period. Try again.",
        );
      return body;
    },
    [filters],
  );
  const salesResource = useDashboardResource(salesKey, loadSales, {
    enabled: !checking && !!period,
  });
  const data = salesResource.data;
  const loading = !calendar || salesResource.loading;
  const error = calendarResource.error || salesResource.error;
  // These panels stay subscribed for their badges. Re-entering a panel also
  // refreshes an old saved list, without hiding it or reloading the calendar.
  useEffect(() => {
    if (checking) return;
    if (
      tab === "overview" ||
      (tab === "review" && reviewSection === "historical")
    )
      void cache
        .read("workbook-flags", (signal) =>
          getWorkbookExclusions("all", signal),
        )
        .catch(() => undefined);
    if ((tab === "overview" || tab === "items") && fiscalPeriod)
      void cache.read(salesKey, loadSales).catch(() => undefined);
  }, [cache, checking, tab, reviewSection, fiscalPeriod, salesKey, loadSales]);
  const mappingChanged = () =>
    cache.invalidatePrefixes(
      "accounts",
      "customers:",
      "customer-orders:",
      "sales:",
      "workbook-flags",
      "ongoing-review",
      "pricing:",
    );
  const companyChanged = (accountsFresh = false) =>
    cache.invalidatePrefixes(
      ...(accountsFresh ? ["customers:"] : ["accounts", "customers:"]),
    );
  const salesChanged = () =>
    cache.invalidatePrefixes(
      "sales:",
      "customer-orders:",
      "workbook-flags",
      "ongoing-review",
      "pricing:",
    );
  const customerChanged = (
    kind: "company" | "mapping" | "order" = "mapping",
  ) => {
    if (kind === "company") companyChanged();
    else if (kind === "order") salesChanged();
    else mappingChanged();
  };
  const selectPeriod = (key: string) => {
    setPeriodKey(key);
    setOpenPeriod(key);
  };

  const reviewYears = [
    ...new Set(flags?.periods.map((p) => p.year) ?? []),
  ].sort((a, b) => b - a);
  const flaggedPeriods = (flags?.periods ?? [])
    .filter(
      (p) =>
        p.number === period?.number &&
        (p.year === year || p.year === (year ?? 0) - 1) &&
        p.pendingCount > 0,
    )
    .sort((a, b) => b.year - a.year);
  const reviewPeriod = flags?.periods.find((p) =>
    reviewPeriodKeys?.includes(p.key),
  );
  const reviewPeriods = (flags?.periods ?? [])
    .filter((p) =>
      reviewPeriodKeys
        ? reviewPeriodKeys.includes(p.key)
        : reviewYear === "all" || p.year === reviewYear,
    )
    .sort((a, b) => b.year - a.year || a.number - b.number);
  const scopedPeriods = [...reviewPeriods].sort((a, b) =>
    a.start.localeCompare(b.start),
  );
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
  const openReview = (keys?: string[]) => {
    setReviewSection("historical");
    setOrderChannel(null);
    setReviewOrderId(null);
    setReviewPeriodKeys(keys ?? null);
    setClosedReviewPeriods([]);
    setReviewStatus("pending");
    setReviewYear("all");
    if (keys?.[0]) setOpenPeriod(keys[0]);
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
          {(tab === "overview" || tab === "items") && (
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
                          ?.pendingCount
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
            aria-current={tab === "items" ? "page" : undefined}
            onClick={() => {
              setOrderChannel(null);
              setTab("items");
            }}
          >
            Item performance
          </button>
          <button
            aria-current={managing ? "page" : undefined}
            onClick={() => {
              setOrderChannel(null);
              setTab(lastManagementView.current);
            }}
          >
            Flags &amp; mapping
            {flags &&
            ongoingPending !== null &&
            flags.pendingCount + ongoingPending > 0 ? (
              <span>{flags.pendingCount + ongoingPending} flags</span>
            ) : null}
          </button>
        </nav>
        {tab === "overview" && flagsError && (
          <div className={styles.periodFlags}>
            <button
              className={styles.flagBadge}
              onClick={flagsResource.refresh}
            >
              Flags unavailable · Retry
            </button>
          </div>
        )}
      </div>
      {managing && (
        <nav
          className={styles.managementTabs}
          aria-label="Shopify flags and mapping"
        >
          <button
            aria-current={tab === "review" ? "page" : undefined}
            onClick={() => {
              setOrderChannel(null);
              setReviewSection("ongoing");
              setTab("review");
            }}
          >
            Unclassified
          </button>
          <button
            aria-current={tab === "companies" ? "page" : undefined}
            onClick={() => setTab("companies")}
          >
            Companies
          </button>
          <button
            aria-current={tab === "customers" ? "page" : undefined}
            onClick={() => {
              setLinkingCompany(null);
              setCustomerLookup(undefined);
              setTab("customers");
            }}
          >
            Customers
          </button>
          <button
            aria-current={tab === "prices" ? "page" : undefined}
            disabled={!period}
            onClick={() => openPricing()}
          >
            Order pricing
          </button>
        </nav>
      )}
      <main
        id="dbac-panel"
        aria-busy={
          tab === "overview" || tab === "items"
            ? loading && !error
            : tab === "review" && reviewSection === "historical"
              ? !flags && !flagsError
              : false
        }
      >
        {tab === "items" && (
          <ItemPerformance
            data={data}
            loading={loading && !error}
            periodLabel={period ? `FY${period.year} · P${period.number}` : ""}
          />
        )}
        {tab === "companies" && (
          <Companies
            onChanged={companyChanged}
            onLinkCustomers={(company) => {
              setLinkingCompany(company);
              setCustomerLookup(undefined);
              setTab("customers");
            }}
          />
        )}
        {tab === "customers" && (
          <Customers
            onChanged={customerChanged}
            preferredCompany={linkingCompany}
            onClearCompany={() => setLinkingCompany(null)}
            initialSearch={customerLookup}
            autoOpenCustomer={!!customerLookup}
          />
        )}
        {(tab === "overview" || tab === "items" || tab === "prices") &&
          error && (
            <div role="alert" className={styles.error}>
              {error}{" "}
              <button
                onClick={() => {
                  calendarResource.refresh();
                  salesResource.refresh();
                }}
              >
                Retry
              </button>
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
              if (channel === "unclassified") {
                const matching = (flags?.periods ?? []).filter(
                  (p) =>
                    p.number === period?.number &&
                    (p.year === year || p.year === (year ?? 0) - 1),
                );
                if (matching.some((p) => p.pendingCount > 0))
                  openReview(matching.map((p) => p.key));
                else {
                  setOrderChannel(null);
                  setReviewSection("ongoing");
                  setTab("review");
                }
              } else setOrderChannel(channel);
            }}
            onReview={() =>
              openReview(
                (flags?.periods ?? [])
                  .filter(
                    (p) =>
                      p.number === period?.number &&
                      (p.year === year || p.year === (year ?? 0) - 1),
                  )
                  .map((p) => p.key),
              )
            }
            onMissingPrices={(comparison = false) =>
              openPricing({ comparison, missing: true })
            }
            onPricing={() => openPricing()}
            flaggedPeriods={flaggedPeriods}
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
            onSaved={salesChanged}
          />
        )}
        {tab === "review" && (
          <div
            className={styles.reviewSections}
            role="group"
            aria-label="Review sections"
          >
            <button
              aria-pressed={reviewSection === "ongoing"}
              onClick={() => setReviewSection("ongoing")}
            >
              New orders{ongoingPending ? <span>{ongoingPending}</span> : null}
            </button>
            <button
              aria-pressed={reviewSection === "historical"}
              onClick={() => setReviewSection("historical")}
            >
              Historical
              {flags?.pendingCount ? <span>{flags.pendingCount}</span> : null}
            </button>
          </div>
        )}
        {tab === "review" && reviewSection === "ongoing" && (
          <OngoingReview
            onChanged={(kind) => {
              if (kind === "mapping") mappingChanged();
              else cache.invalidatePrefixes("ongoing-review");
            }}
            onMapCustomer={(customerId, orderNumber) => {
              setLinkingCompany(null);
              setCustomerLookup(customerId ?? orderNumber);
              setTab("customers");
            }}
          />
        )}
        {tab === "review" &&
          reviewSection === "historical" &&
          reviewOrderId && (
            <WorkbookOrderReview
              key={reviewOrderId}
              orderId={reviewOrderId}
              onBack={() => setReviewOrderId(null)}
              onSaved={salesChanged}
            />
          )}
        {tab === "review" &&
          reviewSection === "historical" &&
          !reviewOrderId && (
            <section
              className={styles.review}
              aria-label="Workbook differences by fiscal period"
            >
              <div className={styles.reviewHeading}>
                <h2>
                  Historical
                  {reviewPeriod ? ` · P${reviewPeriod.number}` : ""}
                </h2>
                {reviewPeriodKeys ? (
                  <button
                    className={styles.flagBadge}
                    onClick={() => openReview()}
                  >
                    All periods
                  </button>
                ) : (
                  <label className={styles.reviewYear}>
                    Year{" "}
                    <select
                      aria-label="Review year"
                      value={reviewYear}
                      onChange={(e) =>
                        setReviewYear(
                          e.target.value === "all"
                            ? "all"
                            : Number(e.target.value),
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
                )}
              </div>
              <p>
                {reviewPeriodKeys
                  ? `${reviewPeriods.map((p) => `FY${p.year}`).join(" & ")} · Selected period and last year only`
                  : reviewStart && reviewEnd
                    ? `${formatDate(reviewStart)} – ${formatDate(reviewEnd)} · Workbook review only`
                    : "Loading workbook coverage…"}
              </p>
              <div className={styles.reviewFilters} aria-label="Flag status">
                <button
                  aria-pressed={reviewStatus === "pending"}
                  onClick={() => setReviewStatus("pending")}
                >
                  Needs review{" "}
                  <span>
                    {reviewPeriods.reduce((sum, p) => sum + p.pendingCount, 0)}
                  </span>
                </button>
                <button
                  aria-pressed={reviewStatus === "resolved"}
                  onClick={() => setReviewStatus("resolved")}
                >
                  Reviewed{" "}
                  <span>
                    {reviewPeriods.reduce((sum, p) => sum + p.resolvedCount, 0)}
                  </span>
                </button>
              </div>
              {flagsError ? (
                <div role="alert" className={styles.error}>
                  {flagsError}{" "}
                  <button onClick={flagsResource.refresh}>Retry</button>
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
                reviewPeriods.map((group, index) => {
                  const visibleOrders = group.orders.filter((order) =>
                    reviewStatus === "pending"
                      ? order.state === "pending"
                      : order.state !== "pending",
                  );
                  return (
                    <Fragment key={group.key}>
                      {(index === 0 ||
                        reviewPeriods[index - 1].year !== group.year) && (
                        <h3 className={styles.reviewYearTitle}>
                          FY{group.year}
                        </h3>
                      )}
                      <details
                        key={group.key}
                        open={
                          reviewPeriodKeys
                            ? !closedReviewPeriods.includes(group.key)
                            : openPeriod === group.key
                        }
                        className={styles.period}
                      >
                        <summary
                          onClick={(e) => {
                            e.preventDefault();
                            if (reviewPeriodKeys) {
                              setClosedReviewPeriods((previous) =>
                                previous.includes(group.key)
                                  ? previous.filter((key) => key !== group.key)
                                  : [...previous, group.key],
                              );
                            } else
                              setOpenPeriod(
                                openPeriod === group.key ? "" : group.key,
                              );
                          }}
                        >
                          <strong>P{group.number}</strong>
                          <span>
                            {reviewStatus === "pending" && visibleOrders.length
                              ? "⚑ "
                              : ""}
                            {visibleOrders.length}{" "}
                            {reviewStatus === "pending"
                              ? "need review"
                              : "reviewed"}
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
                        {visibleOrders.length === 0 ? (
                          <p className={styles.empty}>
                            {reviewStatus === "pending"
                              ? "No orders need review."
                              : "No reviewed orders."}
                          </p>
                        ) : (
                          <ul>
                            {visibleOrders.map((order) => (
                              <li key={order.id}>
                                <button
                                  type="button"
                                  className={styles.orderFlag}
                                  onClick={() => setReviewOrderId(order.id)}
                                >
                                  <span
                                    className={
                                      order.state === "pending"
                                        ? styles.flagDot
                                        : styles.reviewedDot
                                    }
                                    aria-hidden="true"
                                  />
                                  <span className={styles.flagIdentity}>
                                    <strong>
                                      {order.number} · {order.customer}
                                    </strong>
                                    <small>
                                      {
                                        CHANNEL_LABELS[
                                          order.channel as keyof typeof CHANNEL_LABELS
                                        ]
                                      }{" "}
                                      ·{" "}
                                      {order.state === "pending"
                                        ? order.stale
                                          ? "Changed since review · excluded"
                                          : "Missing from workbook · excluded"
                                        : order.state === "included"
                                          ? "Approved for sales"
                                          : "Confirmed excluded"}
                                    </small>
                                    {order.review &&
                                      order.state !== "pending" && (
                                        <small>
                                          {order.review.actor.name ||
                                            order.review.actor.email ||
                                            `User ${order.review.actor.id}`}{" "}
                                          ·{" "}
                                          {new Date(
                                            order.review.savedAt,
                                          ).toLocaleString("en-US", {
                                            timeZone: "America/Chicago",
                                          })}{" "}
                                          CT
                                        </small>
                                      )}
                                  </span>
                                  <span className={styles.reviewAction}>
                                    {order.state === "pending"
                                      ? "Review"
                                      : "View decision"}{" "}
                                    →
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </details>
                    </Fragment>
                  );
                })
              )}
            </section>
          )}
      </main>
      {tab === "overview" && orderChannel !== null && data && (
        <OrdersDrawer
          key={`${periodKey}:${orderChannel}`}
          filters={{
            ...data.filters,
            businessChannel: orderChannel,
          }}
          shopDomain={data.shopDomain}
          financialBasis={data.financialBasis}
          onPricingOrder={(orderId) => openPricing({ orderId })}
          onClose={() => setOrderChannel(null)}
        />
      )}
    </div>
  );
}
