import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getDbacOrders } from "./api";
import { channelLabel } from "./channelMapping";
import { downloadCsv } from "./exports";
import {
  fhOrderNotice,
  invoiceOrderNotice,
  orderCsvRows,
  orderMoneyColumns,
  orderMoneyValue,
} from "./financialPresentation";
import { Skeleton, SkeletonRows } from "./LoadingSkeleton";
import type { DbacFilters, DbacOrdersResponse } from "./types";
import {
  formatDate,
  formatMoney,
  formatQuantity,
  salesQuery,
  SOURCE_LABELS,
} from "./utils";
import styles from "./DbacSalesDashboard.module.css";

export function OrdersDrawer({
  filters,
  shopDomain,
  financialBasis,
  invoiceMode = false,
  onClose,
  onPricingOrder,
}: {
  filters: DbacFilters;
  shopDomain: string;
  financialBasis?: "sales_events" | "order_snapshots";
  invoiceMode?: boolean;
  onClose: () => void;
  onPricingOrder?: (orderId: string) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<DbacOrdersResponse | null>(null);
  const [dataKey, setDataKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const filterKey = salesQuery(filters).toString();
  const requestKey = `${filterKey}:${page}:${search}`;
  const waiting = loading || query.trim() !== search;
  const visibleData =
    !waiting && dataKey === requestKey && data?.page === page ? data : null;
  const events =
    (visibleData?.financialBasis ?? financialBasis) === "sales_events";
  const moneyColumns = orderMoneyColumns(events, invoiceMode);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(query.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    void getDbacOrders(filters, page, controller.signal, search)
      .then((body) => {
        if (!controller.signal.aborted) {
          setData(body);
          setDataKey(requestKey);
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Unable to load orders.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // filterKey includes the complete request, including sorted payment statuses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, page, search, retry]);

  useEffect(() => {
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    close.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      trigger?.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div className={styles.drawerLayer}>
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dbac-orders-title"
        aria-describedby="dbac-orders-scope"
        className={styles.drawer}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          if (event.key !== "Tab") return;
          const focusable = dialog.current?.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]',
          );
          if (!focusable?.length) return;
          const first = focusable[0],
            last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className={styles.drawerHeader}>
          <div>
            <h2 id="dbac-orders-title">Orders</h2>
            <p id="dbac-orders-scope">
              {formatDate(filters.start)} – {formatDate(filters.end)} ·{" "}
              {filters.source === "all"
                ? "All captured order types"
                : SOURCE_LABELS[filters.source]}
              {filters.businessChannel && filters.businessChannel !== "all"
                ? ` · ${channelLabel(filters.businessChannel)}`
                : ""}
              {" · "}
              {filters.payments.length === 3 &&
              ["paid", "partially_refunded", "refunded"].every((status) =>
                filters.payments.includes(
                  status as (typeof filters.payments)[number],
                ),
              )
                ? "Excl. pending"
                : `${filters.payments.length} payment statuses`}
            </p>
            {events && (
              <p className={styles.drawerAccounting}>
                {filters.dateBasis === "invoice" ? (
                  "Initial sales and order counts use the reporting date; later edits and reversals use their activity dates. Hover over a date to see the original order date and the date source."
                ) : (
                  <>
                    Amounts reflect activity in the selected dates. Earlier
                    orders can appear when they have sales or reversals in this
                    period; the Overview’s Orders metric counts orders placed in
                    the period.
                  </>
                )}
              </p>
            )}
          </div>
          <button
            ref={close}
            className={styles.closeButton}
            onClick={onClose}
            aria-label="Close orders"
          >
            ✕
          </button>
        </div>
        <div className={styles.drawerSearch}>
          <label className={styles.srOnly} htmlFor="dbac-order-search">
            Search order number
          </label>
          <input
            id="dbac-order-search"
            type="search"
            placeholder="Search order number"
            maxLength={100}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span aria-live="polite">
            {visibleData ? (
              `${formatQuantity(visibleData.total)} ${visibleData.total === 1 ? "order" : "orders"}`
            ) : waiting ? (
              <Skeleton width={80} height={12} />
            ) : (
              ""
            )}
          </span>
          <button
            className={styles.button}
            disabled={!visibleData?.orders.length}
            title="Export the currently displayed page of orders"
            onClick={() => {
              if (!visibleData) return;
              downloadCsv(
                `shopify-orders-${filters.businessChannel ?? "all"}-${filters.start}-${filters.end}-${filters.dateBasis ?? "sales"}-dates-page-${page}.csv`,
                orderCsvRows(
                  visibleData.orders,
                  events,
                  invoiceMode,
                  filters.dateBasis,
                ),
              );
            }}
          >
            Export CSV
          </button>
        </div>
        <div className={styles.drawerBody} aria-busy={waiting}>
          {waiting && (
            <span className={styles.srOnly} role="status">
              Loading orders…
            </span>
          )}
          {!waiting && error && (
            <div className={styles.error} role="alert">
              <p>{error}</p>
              <button
                className={styles.button}
                onClick={() => setRetry((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          )}
          {visibleData && visibleData.orders.length === 0 && (
            <p className={styles.empty}>No orders match this selection.</p>
          )}
          {(waiting || (visibleData && visibleData.orders.length > 0)) && (
            <div
              className={styles.tableScroll}
              tabIndex={0}
              role="region"
              aria-label="Scrollable orders"
            >
              <table className={styles.ordersTable}>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>
                      {filters.dateBasis === "invoice"
                        ? "Reporting date"
                        : "Placed date (CT)"}
                    </th>
                    <th>Order type</th>
                    <th>Business category / account</th>
                    <th>Payment</th>
                    <th>Fulfillment</th>
                    {moneyColumns.map((column) => (
                      <th key={column.key} className={styles.numeric}>
                        {column.label}
                      </th>
                    ))}
                    <th>
                      <span className={styles.srOnly}>Shopify order</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {waiting ? (
                    <SkeletonRows columns={7 + moneyColumns.length} />
                  ) : (
                    visibleData?.orders.map((order) => {
                      const numericId = order.id.match(/(?:^|\/)(\d+)$/)?.[1];
                      const url =
                        numericId &&
                        /^[a-z0-9-]+\.myshopify\.com$/i.test(shopDomain)
                          ? `https://${shopDomain}/admin/orders/${numericId}`
                          : null;
                      return (
                        <tr key={order.id}>
                          <th scope="row">
                            {order.name}
                            {events &&
                              onPricingOrder &&
                              ((order.discounts ?? 0) !== 0 ||
                                (order.invoiceAdjustment ?? 0) !== 0 ||
                                !!order.missingInvoiceOrders) && (
                                <button
                                  type="button"
                                  className={styles.orderPricingLink}
                                  onClick={() => onPricingOrder(order.id)}
                                >
                                  View pricing →
                                </button>
                              )}
                            {invoiceMode && invoiceOrderNotice(order) && (
                              <small className={styles.orderActivityNote}>
                                {invoiceOrderNotice(order)}
                              </small>
                            )}
                            {events && !invoiceMode && fhOrderNotice(order) && (
                              <small className={styles.orderActivityNote}>
                                {fhOrderNotice(order)}
                              </small>
                            )}
                            {events && order.financialComplete !== true && (
                              <small className={styles.orderActivityNote}>
                                History incomplete
                              </small>
                            )}
                          </th>
                          <td>
                            <span
                              title={`Placed ${formatDate(order.date)}${filters.dateBasis === "invoice" ? ` · Date basis: ${order.dateBasis ?? "order"}` : ""}`}
                            >
                              {formatDate(
                                filters.dateBasis === "invoice"
                                  ? (order.reportingDate ?? order.date)
                                  : order.date,
                              )}
                            </span>
                            {events && order.placedInPeriod === false && (
                              <small className={styles.orderActivityNote}>
                                Earlier order · period activity
                              </small>
                            )}
                          </td>
                          <td title={order.sourceName ?? undefined}>
                            {SOURCE_LABELS[order.source]}
                          </td>
                          <td>
                            {order.businessChannel
                              ? channelLabel(order.businessChannel)
                              : "—"}
                            {order.accountName && (
                              <small className={styles.orderActivityNote}>
                                {order.accountName}
                              </small>
                            )}
                          </td>
                          <td>{order.paymentStatus.replaceAll("_", " ")}</td>
                          <td>
                            {order.fulfillmentStatus?.replaceAll("_", " ") ??
                              "—"}
                          </td>
                          {moneyColumns.map((column) => (
                            <td key={column.key} className={styles.numeric}>
                              {formatMoney(
                                orderMoneyValue(order, column),
                                order.currency,
                              )}
                            </td>
                          ))}
                          <td>
                            {url && (
                              <a href={url} target="_blank" rel="noreferrer">
                                Open in Shopify ↗
                              </a>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className={styles.drawerFooter}>
          <span>
            {visibleData ? (
              `${formatQuantity(visibleData.orders.length ? (visibleData.page - 1) * visibleData.pageSize + 1 : 0)}–${formatQuantity(visibleData.orders.length ? (visibleData.page - 1) * visibleData.pageSize + visibleData.orders.length : 0)} of ${formatQuantity(visibleData.total)}`
            ) : waiting ? (
              <Skeleton width={140} height={12} />
            ) : (
              "Orders from the captured Shopify feed"
            )}
            <small className={styles.exportScope}>
              CSV exports this page ·{" "}
              {filters.dateBasis === "invoice"
                ? "reporting dates and original placed dates"
                : events
                  ? "amounts by activity date, placed dates in CT"
                  : "dates in CT"}
            </small>
          </span>
          <div>
            <button
              className={styles.button}
              disabled={waiting || page <= 1}
              onClick={() => setPage((n) => n - 1)}
            >
              Previous
            </button>
            <button
              className={styles.button}
              disabled={waiting || !visibleData?.hasMore}
              onClick={() => setPage((n) => n + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
