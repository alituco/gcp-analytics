import { useEffect, useRef, useState } from "react";
import {
  getOrderPricingList,
  getOrderPricingOrder,
  PricingError,
  saveOrderPricing,
  type OrderPricingListResponse,
  type PricingMode,
  type PricingOrder,
  type PricingReviewScope,
} from "./pricingApi";
import {
  changedOutsidePeriod,
  datedPricePreview,
  defaultPriceExplanation,
  orderPricePreview,
  matchesPricingReviewScope,
  parseMerchandiseAmount,
  priceDifference,
  pricingDecisionLabel,
  PRICING_CHANNEL_LABELS,
  pricingCancellationDate,
  pricingReviewLabel,
  pricingSavedTime,
  totalPricePreview,
} from "./pricingPresentation";
import type { BusinessChannel, DbacFilters } from "./types";
import { formatDate, formatMoney, salesQuery } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./OrderPricing.module.css";
import { useDashboardResource } from "./dashboardSession";
import { pricingAdjustmentBreakdown } from "./fhSalesPresentation";
import { reviewActor } from "./workbookReviewPresentation";

type Props = {
  filters: DbacFilters;
  periodLabel: string;
  initialFilter?: PricingReviewScope;
  initialOrderId?: string;
  initialChannel?: BusinessChannel | "all";
  onBack: () => void;
  onSaved: () => void;
};

function PricingHistory({ order }: { order: PricingOrder }) {
  const source = order.savedSource ?? order.pricingHistory?.[0]?.source;
  return (
    <section className={styles.pricingHistory} aria-label="Pricing history">
      {order.pricingSavedBy && (
        <p className={styles.savedBy}>
          Saved by {reviewActor(order.pricingSavedBy)}
          {order.pricingSavedAt && (
            <>
              {" · "}
              <time dateTime={order.pricingSavedAt}>
                {pricingSavedTime(order.pricingSavedAt)}
              </time>
            </>
          )}
        </p>
      )}
      {source && <p className={styles.savedSource}>Source: {source}</p>}
      <details>
        <summary>Pricing history</summary>
        {order.pricingHistory?.length ? (
          <ol>
            {order.pricingHistory.map((event) => (
              <li key={event.id}>
                <strong>
                  {event.after?.mode === "default"
                    ? "Reset to automatic pricing"
                    : pricingDecisionLabel(event.after, order.currency)}
                </strong>
                <p>
                  Previous: {pricingDecisionLabel(event.before, order.currency)}
                </p>
                {event.source && <p>Source: {event.source}</p>}
                <small>
                  {reviewActor(event.actor)} ·{" "}
                  <time dateTime={event.savedAt}>
                    {pricingSavedTime(event.savedAt)}
                  </time>
                </small>
              </li>
            ))}
          </ol>
        ) : (
          <p>
            {order.pricingHistory
              ? "No saved pricing changes."
              : "Pricing history unavailable. Reload this order."}
          </p>
        )}
        {order.pricingHistoryHasMore && (
          <p>Showing the most recent pricing changes.</p>
        )}
      </details>
    </section>
  );
}

function OrderReceipt({
  order,
  data,
  filters,
  periodLabel,
  onSaved,
  onReload,
  onSaving,
}: {
  order: PricingOrder;
  data: OrderPricingListResponse;
  filters: DbacFilters;
  periodLabel: string;
  onSaved: () => void;
  onReload: () => void;
  onSaving: (saving: boolean) => void;
}) {
  const [mode, setMode] = useState<PricingMode>(order.activeMode);
  const [amount, setAmount] = useState(order.manualAmount ?? "");
  const [source, setSource] = useState(order.savedSource ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const money = (value: number | null) =>
    value === null
      ? "Unavailable"
      : formatMoney(value === 0 ? 0 : value, order.currency);
  const sameAmount =
    parseMerchandiseAmount(amount) ===
    parseMerchandiseAmount(order.manualAmount ?? "");
  const dirty =
    mode !== order.activeMode ||
    (mode === "manual_amount" && !sameAmount) ||
    (mode !== "default" && source.trim() !== (order.savedSource ?? "").trim());
  const preview = dirty
    ? orderPricePreview(order, mode, amount)
    : order.currentSales;
  const difference = priceDifference(preview, order.currentSales);
  const ready =
    dirty &&
    order.canEdit &&
    !conflict &&
    !saving &&
    (mode === "default" ||
      (source.trim().length >= 3 && source.trim().length <= 500)) &&
    (mode !== "manual_amount" || parseMerchandiseAmount(amount) !== null);
  const channel = PRICING_CHANNEL_LABELS[order.channel];
  const adjustment =
    preview === null || order.netMerchandise === null || order.shipping === null
      ? null
      : priceDifference(
          preview,
          Math.round((order.netMerchandise + order.shipping) * 100) / 100,
        );
  const currentAdjustmentBreakdown = pricingAdjustmentBreakdown(order);
  const cancelledDate = pricingCancellationDate(order.cancelledAt);
  const outside =
    dirty &&
    changedOutsidePeriod(order, mode, amount, filters.start, filters.end);
  const manual = order.defaultMode === "manual_amount";
  const shippingOnly =
    order.netMerchandise === 0 &&
    order.currentAdjustment === 0 &&
    order.shipping !== null &&
    order.shipping > 0 &&
    order.currentSales === order.shipping;
  const zeroWithoutDiscount =
    order.originalNet === 0 && order.originalDiscount === 0;
  const defaultLabel = manual
    ? "Keep flagged"
    : order.defaultMode === "restore_discount"
      ? "Restore product value"
      : "Keep discount";
  const options: { mode: PricingMode; label: string }[] = manual
    ? [
        {
          mode: "default",
          label: "Keep flagged",
        },
        {
          mode: "manual_amount",
          label: "Add confirmed product price",
        },
      ]
    : [
        {
          mode: "default",
          label: `Default: ${defaultLabel.toLowerCase()}`,
        },
        {
          mode: "keep_discount",
          label: "Keep discount",
        },
        {
          mode: "restore_discount",
          label: "Add discount back",
        },
      ];
  const impacts = [
    {
      label: `This order · ${periodLabel}`,
      current: order.currentSales,
      next: preview,
    },
    {
      label: `${channel} · ${periodLabel}`,
      current: data.channelSales[order.channel] ?? null,
      next: totalPricePreview(
        data.channelSales[order.channel] ?? null,
        order.currentSales,
        preview,
      ),
    },
    {
      label: `All channels · ${periodLabel}`,
      current: data.periodSales,
      next: totalPricePreview(data.periodSales, order.currentSales, preview),
    },
  ];
  return (
    <article
      className={styles.receipt}
      aria-label={`Pricing for ${order.number}`}
    >
      <div className={styles.receiptHeader}>
        <div>
          <div className={styles.eyebrow}>
            {channel} · {formatDate(order.date)}
          </div>
          <h3>{order.number}</h3>
          <p className={styles.customer}>
            <span>Customer</span>
            <strong>{order.customer}</strong>
          </p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      {(cancelledDate || order.paymentStatus || order.fulfillmentStatus) && (
        <section
          className={styles.orderStatus}
          aria-label="Captured order status"
        >
          {cancelledDate && (
            <p className={styles.cancelledStatus}>
              <strong>Cancelled</strong> · {formatDate(cancelledDate)} · CT
            </p>
          )}
          {order.paymentStatus && (
            <p>
              Payment: {order.paymentStatus.replaceAll("_", " ").toLowerCase()}
            </p>
          )}
          {order.fulfillmentStatus && (
            <p>
              Fulfillment:{" "}
              {order.fulfillmentStatus.replaceAll("_", " ").toLowerCase()}
            </p>
          )}
        </section>
      )}
      <div className={styles.currentSummary} data-shipping-only={shippingOnly}>
        <div>
          <span>Currently counted in sales · {periodLabel}</span>
          <strong>{money(order.currentSales)}</strong>
        </div>
        {shippingOnly ? (
          <p className={styles.shippingCounted}>
            <b>All {money(order.currentSales)} comes from shipping.</b>
            <span>
              Products {money(0)} + Shipping {money(order.shipping)}
            </span>
          </p>
        ) : (
          <p>
            {currentAdjustmentBreakdown &&
            currentAdjustmentBreakdown.reversed > 0
              ? pricingReviewLabel(order)
              : order.missingPrice
                ? "Product price not confirmed"
                : order.activeMode === "default"
                  ? `Default: ${defaultLabel.toLowerCase()}`
                  : "Saved price decision"}
          </p>
        )}
      </div>
      {order.missingPrice && (
        <p className={styles.warning}>
          {zeroWithoutDiscount
            ? "Flagged: products were priced at $0. No discount was applied."
            : "Flagged: the original product price is missing."}
        </p>
      )}
      {order.pricingStale && (
        <p className={styles.warning}>Order changed. Review the price again.</p>
      )}
      {!order.financialComplete && (
        <p className={styles.warning}>
          Financial history incomplete. Refresh needed.
        </p>
      )}
      <section
        className={styles.original}
        aria-label="Original Shopify receipt"
      >
        <div className={styles.sectionTitle}>
          <h4>Shopify receipt</h4>
        </div>
        <div className={styles.itemTable}>
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Qty</th>
                <th>Original</th>
                <th>Discount</th>
                <th>After discount</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.title}</td>
                  <td data-label="Qty">{item.quantity ?? "—"}</td>
                  <td data-label="Original">{money(item.gross)}</td>
                  <td data-label="Discount">
                    {item.discount === null
                      ? "Unavailable"
                      : money(-item.discount)}
                  </td>
                  <td data-label="After discount">{money(item.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!order.items.length && (
          <p className={styles.muted}>Item detail is unavailable.</p>
        )}
        <dl className={styles.receiptTotals}>
          {!manual && (
            <>
              <div>
                <dt>Products before discount</dt>
                <dd>{money(order.originalMerchandise)}</dd>
              </div>
              <div>
                <dt>Discount</dt>
                <dd>
                  {order.originalDiscount === null
                    ? "Unavailable"
                    : money(-order.originalDiscount)}
                </dd>
              </div>
            </>
          )}
          <div className={styles.receiptSum}>
            <dt>Products recorded in Shopify</dt>
            <dd>{money(order.originalNet)}</dd>
          </div>
        </dl>
      </section>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!ready) return;
          setError("");
          setSaving(true);
          onSaving(true);
          try {
            await saveOrderPricing(order, mode, amount, source);
            onSaved();
          } catch (caught) {
            setError(
              caught instanceof Error
                ? caught.message
                : "Unable to save this order.",
            );
            setConflict(
              caught instanceof PricingError && caught.status === 409,
            );
          } finally {
            setSaving(false);
            onSaving(false);
          }
        }}
      >
        <fieldset
          className={styles.choices}
          disabled={saving || !order.canEdit || conflict}
        >
          <legend>{manual ? "Product price" : "Discount"}</legend>
          {options.map((option) => (
            <label
              className={styles.choice}
              key={option.mode}
              data-selected={mode === option.mode}
            >
              <input
                type="radio"
                name={`pricing-${order.id}`}
                value={option.mode}
                checked={mode === option.mode}
                onChange={() => {
                  setMode(option.mode);
                  setError("");
                }}
              />
              <span>
                <strong>{option.label}</strong>
              </span>
              {option.mode === order.activeMode && (
                <em>{order.activeMode === "default" ? "Default" : "Saved"}</em>
              )}
            </label>
          ))}
        </fieldset>
        {mode === "manual_amount" && (
          <label className={styles.field}>
            Product amount ({order.currency ?? "USD"})
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              pattern="[0-9]{1,8}(\.[0-9]{1,2})?"
              required
              disabled={!order.canEdit || saving || conflict}
            />
            <small>
              Products only, excluding shipping and tax. $0 is valid.
            </small>
          </label>
        )}
        {mode !== "default" && (
          <label className={styles.field}>
            Source
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="Invoice or order note"
              minLength={3}
              maxLength={500}
              required
              disabled={!order.canEdit || saving || conflict}
            />
          </label>
        )}
        {dirty && (
          <section className={styles.impact} aria-label="Sales impact preview">
            <div className={styles.sectionTitle}>
              <h4>After saving</h4>
              <span className={styles.unsaved}>Not saved</span>
            </div>
            <div className={styles.priceChange}>
              <span>{money(order.currentSales)}</span>
              <span aria-hidden="true">→</span>
              <strong>{money(preview)}</strong>
            </div>
            <p className={styles.delta}>
              {difference === null
                ? "Enter a confirmed amount to preview the change."
                : difference === 0
                  ? `No change to ${periodLabel} sales.`
                  : `${difference > 0 ? "+" : ""}${money(difference)} to ${channel} and total sales · ${periodLabel}`}
            </p>
            {manual && mode === "default" && !order.missingPrice && (
              <p className={styles.warning}>
                The missing-price flag will reopen.
              </p>
            )}
            {outside && (
              <p className={styles.warning}>
                Also affects other dates. See details.
              </p>
            )}
          </section>
        )}
        {order.hasChanges && (
          <p className={styles.muted}>
            Includes later edits or returns. See details.
          </p>
        )}
        <details className={styles.details}>
          <summary>Calculation details</summary>
          <p>{defaultPriceExplanation(order)}</p>
          <p>
            {periodLabel} · {formatDate(filters.start)} –{" "}
            {formatDate(filters.end)}. Shipping included; tax excluded. Shopify
            is unchanged.
          </p>
          {order.accountName && order.accountName !== order.customer && (
            <p>Account: {order.accountName}</p>
          )}
          {order.customerId && (
            <p>Customer ID: {order.customerId.split("/").at(-1)}</p>
          )}
          {order.manualDate && (
            <p>
              Confirmed product amounts apply on {formatDate(order.manualDate)}.
            </p>
          )}
          {data.orders.some((item) => item.missingPrice) && (
            <p>
              Totals include known amounts; missing prices are not estimated.
            </p>
          )}
          <dl className={styles.equation}>
            <div>
              <dt>Shopify merchandise after discounts & reversals</dt>
              <dd>{money(order.netMerchandise)}</dd>
            </div>
            <div>
              <dt>+ Reporting adjustment</dt>
              <dd>{money(adjustment)}</dd>
            </div>
            <div>
              <dt>+ Shipping counted in sales</dt>
              <dd>{money(order.shipping)}</dd>
            </div>
            <div className={styles.equationTotal}>
              <dt>= Order counted in {periodLabel}</dt>
              <dd>{money(preview)}</dd>
            </div>
          </dl>
          <div className={styles.impactTable}>
            <table>
              <thead>
                <tr>
                  <th>Sales impact</th>
                  <th>Counted now</th>
                  <th>{dirty ? "After save" : "Current"}</th>
                </tr>
              </thead>
              <tbody>
                {impacts.map((impact) => (
                  <tr key={impact.label}>
                    <td>{impact.label}</td>
                    <td>{money(impact.current)}</td>
                    <td>{money(impact.next)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {order.impactDates.length > 0 && (
            <div className={styles.impactTable}>
              <table>
                <thead>
                  <tr>
                    <th>Activity date</th>
                    <th>Channel</th>
                    <th>Counted now</th>
                    <th>Preview</th>
                  </tr>
                </thead>
                <tbody>
                  {order.impactDates.map((date, index) => (
                    <tr key={`${date.date}-${index}`}>
                      <td>{formatDate(date.date)}</td>
                      <td>
                        {PRICING_CHANNEL_LABELS[
                          date.channel as BusinessChannel
                        ] ?? date.channel}
                      </td>
                      <td>{money(date.current)}</td>
                      <td>
                        {money(datedPricePreview(order, date, mode, amount))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
        {!order.canEdit && (
          <p className={styles.warning}>
            Financial review needed before editing.
          </p>
        )}
        {error && (
          <p className={styles.warning} role="alert">
            {error}{" "}
            {conflict && (
              <button
                type="button"
                className={styles.textButton}
                onClick={onReload}
              >
                Reload order
              </button>
            )}
          </p>
        )}
        <div className={styles.saveBar}>
          <span>{dirty ? "Not saved yet" : "No changes"}</span>
          <button type="submit" disabled={!ready}>
            {saving ? "Saving…" : "Save decision"}
          </button>
        </div>
      </form>
      <PricingHistory order={order} />
    </article>
  );
}

export function OrderPricing({
  filters,
  periodLabel,
  initialFilter = "all",
  initialOrderId,
  initialChannel = "all",
  onBack,
  onSaved,
}: Props) {
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<PricingReviewScope>(initialFilter);
  const [channel, setChannel] = useState<BusinessChannel | "all">(
    initialChannel,
  );
  const [selected, setSelected] = useState(initialOrderId ?? "");
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState("");
  const [receipt, setReceipt] = useState<PricingOrder | null>(null);
  const [receiptError, setReceiptError] = useState("");
  const initialReceipt = useRef<{ key: string; order: PricingOrder } | null>(
    null,
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const heading = useRef<HTMLHeadingElement>(null);
  const key = salesQuery(filters).toString();
  const { data, error, refresh, stale } =
    useDashboardResource<OrderPricingListResponse>(
      `pricing:${key}`,
      async (signal) => {
        const { initialOrder, ...list } = await getOrderPricingList(
          filters,
          signal,
          {
            scope,
            channel,
            orderId: selected || initialOrderId,
          },
        );
        // Cache summaries only; hand this freshly fetched receipt to the active
        // view, without retaining its save token in the shared cache.
        if (initialOrder && mounted.current && !signal.aborted)
          initialReceipt.current = { key, order: initialOrder };
        return list;
      },
    );
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    heading.current?.focus({ preventScroll: true });
  }, [key]);
  const orders = (data?.orders ?? []).filter(
    (order) =>
      matchesPricingReviewScope(order, scope) &&
      (channel === "all" || order.channel === channel) &&
      `${order.number} ${order.customer}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const order =
    orders.find((candidate) => candidate.id === selected) ?? orders[0];
  const orderId = order?.id;
  useEffect(() => {
    const controller = new AbortController();
    setReceipt(null);
    setReceiptError("");
    if (stale) return () => controller.abort();
    const prefetched = initialReceipt.current;
    initialReceipt.current = null;
    if (prefetched?.key === key && prefetched.order.id === orderId) {
      setReceipt(prefetched.order);
      return () => controller.abort();
    }
    if (orderId)
      getOrderPricingOrder(filters, orderId, controller.signal)
        .then((body) => {
          if (!controller.signal.aborted) setReceipt(body);
        })
        .catch((caught) => {
          if (!controller.signal.aborted)
            setReceiptError(
              caught instanceof Error
                ? caught.message
                : "Unable to load this order's receipt.",
            );
        });
    return () => controller.abort();
    // The serialized key captures filters; a refreshed list rechecks the receipt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, orderId, data, stale]);

  const reload = () => {
    refresh();
  };
  return (
    <section className={styles.page} aria-label="Order pricing">
      <button className={styles.back} onClick={onBack} disabled={saving}>
        ← Back to sales
      </button>
      <div className={styles.pageHeading}>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            Order pricing
          </h2>
        </div>
        <span>{periodLabel}</span>
      </div>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {error ? (
        <p className={styles.warning} role="alert">
          {error}{" "}
          <button className={styles.textButton} onClick={reload}>
            Reload
          </button>
        </p>
      ) : !data ? (
        <div className={styles.loading}>
          <Skeleton width="100%" height={72} />
          <Skeleton width="100%" height={360} />
        </div>
      ) : (
        <div className={styles.workspace}>
          <aside className={styles.orderList} aria-label="Choose an order">
            <label className={styles.searchLabel}>
              Find an order
              <input
                placeholder="Order number or customer"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                disabled={saving}
              />
            </label>
            <div className={styles.listFilters}>
              <label>
                Show
                <select
                  value={scope}
                  onChange={(event) => {
                    setScope(event.target.value as PricingReviewScope);
                    setSelected("");
                  }}
                  disabled={saving}
                >
                  <option value="all">Discounts & missing prices</option>
                  <option value="missing">Missing prices only</option>
                  <option value="reversed">Reversed pricing only</option>
                </select>
              </label>
              <label>
                Channel
                <select
                  value={channel}
                  onChange={(event) => {
                    setChannel(event.target.value as BusinessChannel | "all");
                    setSelected("");
                  }}
                  disabled={saving}
                >
                  <option value="all">All channels</option>
                  {Object.entries(PRICING_CHANNEL_LABELS).map(
                    ([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <p className={styles.orderCount}>
              {orders.length} {orders.length === 1 ? "order" : "orders"}
            </p>
            <label className={styles.mobileSelect}>
              Order
              <select
                aria-label="Order"
                value={order?.id ?? ""}
                onChange={(event) => setSelected(event.target.value)}
                disabled={saving}
              >
                {orders.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.number} · {item.customer}
                    {item.invoiceAdjustmentReversed != null &&
                    Number.isFinite(item.invoiceAdjustmentReversed) &&
                    item.invoiceAdjustmentReversed > 0
                      ? ` · ${pricingReviewLabel(item)}`
                      : ""}
                  </option>
                ))}
              </select>
            </label>
            <div className={styles.orderButtons}>
              {orders.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={styles.orderButton}
                  aria-pressed={order?.id === item.id}
                  disabled={saving}
                  onClick={() => {
                    setSelected(item.id);
                    setSuccess("");
                  }}
                >
                  <strong>
                    {item.number}
                    <span>
                      {item.currentSales === null
                        ? "—"
                        : formatMoney(item.currentSales, item.currency)}
                    </span>
                  </strong>
                  <span>{item.customer}</span>
                  <small
                    className={
                      item.missingPrice || item.pricingStale
                        ? styles.attention
                        : ""
                    }
                  >
                    {pricingReviewLabel(item)}
                  </small>
                </button>
              ))}
            </div>
          </aside>
          {order && receiptError ? (
            <div className={styles.empty} role="alert">
              <p>{receiptError}</p>
              <button className={styles.textButton} onClick={reload}>
                Reload
              </button>
            </div>
          ) : order && receipt?.id === order.id ? (
            <OrderReceipt
              key={`${receipt.id}:${receipt.expectedToken}`}
              order={receipt}
              data={data}
              filters={filters}
              periodLabel={periodLabel}
              onSaving={setSaving}
              onReload={reload}
              onSaved={() => {
                setSuccess(`${order.number} saved. Sales updated.`);
                setSelected(order.id);
                if (scope === "missing") setScope("all");
                onSaved();
              }}
            />
          ) : order ? (
            <div className={styles.loading} aria-label="Loading order receipt">
              <Skeleton width="100%" height={100} />
              <Skeleton width="100%" height={340} />
            </div>
          ) : (
            <div className={styles.empty}>
              <h3>No orders to review</h3>
              <p>
                {search
                  ? "Try another order number or customer."
                  : scope === "reversed"
                    ? "No reversed pricing adjustments match these filters."
                    : "No discounted or missing-price orders match these filters."}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
