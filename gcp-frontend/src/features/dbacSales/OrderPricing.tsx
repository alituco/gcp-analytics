import { useEffect, useRef, useState } from "react";
import {
  getOrderPricing,
  PricingError,
  saveOrderPricing,
  type OrderPricingResponse,
  type PricingMode,
  type PricingOrder,
} from "./pricingApi";
import {
  changedOutsidePeriod,
  datedPricePreview,
  defaultPriceExplanation,
  orderPricePreview,
  parseMerchandiseAmount,
  priceDifference,
  PRICING_CHANNEL_LABELS,
  totalPricePreview,
} from "./pricingPresentation";
import type { BusinessChannel, DbacFilters } from "./types";
import { formatDate, formatMoney, salesQuery } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./OrderPricing.module.css";

type Props = {
  filters: DbacFilters;
  periodLabel: string;
  initialFilter?: "all" | "missing";
  initialOrderId?: string;
  initialChannel?: BusinessChannel | "all";
  onBack: () => void;
  onSaved: () => void;
};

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
  data: OrderPricingResponse;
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
    value === null ? "Unavailable" : formatMoney(value, order.currency);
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
  const outside =
    dirty &&
    changedOutsidePeriod(order, mode, amount, filters.start, filters.end);
  const manual = order.defaultMode === "manual_amount";
  const options: { mode: PricingMode; label: string; explanation: string }[] =
    manual
      ? [
          {
            mode: "default",
            label: "Leave unresolved",
            explanation:
              "Keep the missing-price flag until an amount is confirmed.",
          },
          {
            mode: "manual_amount",
            label: "Enter confirmed merchandise total",
            explanation:
              "Use a verified amount, excluding shipping and tax. $0 is valid.",
          },
        ]
      : [
          {
            mode: "default",
            label: "Use default (Recommended)",
            explanation:
              order.defaultMode === "restore_discount"
                ? "Restore the fully discounted merchandise value."
                : "Keep the merchandise discount deducted.",
          },
          {
            mode: "keep_discount",
            label: "Keep discount",
            explanation: "Use Shopify’s merchandise amount after discounts.",
          },
          {
            mode: "restore_discount",
            label: "Restore merchandise discount",
            explanation: "Add the merchandise discount back for this order.",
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
          <p>{order.customer}</p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      <div className={styles.currentSummary}>
        <div>
          <span>Currently counted in {periodLabel}</span>
          <strong>{money(order.currentSales)}</strong>
        </div>
        <p>
          {order.missingPrice
            ? "Known sales only · merchandise price missing"
            : order.activeMode === "default"
              ? `Current default · ${order.defaultMode === "restore_discount" ? "full merchandise discount restored" : "discount deducted"}`
              : "Saved override"}
        </p>
      </div>
      {order.pricingStale && (
        <p className={styles.warning}>
          This order changed after its price was saved. The old decision is no
          longer applied. Review the updated receipt.
        </p>
      )}
      {!order.financialComplete && (
        <p className={styles.warning}>
          Financial history is incomplete. Amounts will remain unavailable until
          the order is refreshed.
        </p>
      )}
      <section
        className={styles.original}
        aria-label="Original Shopify receipt"
      >
        <div className={styles.sectionTitle}>
          <h4>Shopify receipt</h4>
          <span>Original merchandise</span>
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
          <div>
            <dt>Original merchandise</dt>
            <dd>{money(order.originalMerchandise)}</dd>
          </div>
          <div>
            <dt>Shopify merchandise discount</dt>
            <dd>
              {order.originalDiscount === null
                ? "Unavailable"
                : money(-order.originalDiscount)}
            </dd>
          </div>
          <div className={styles.receiptSum}>
            <dt>After discount</dt>
            <dd>{money(order.originalNet)}</dd>
          </div>
        </dl>
        {manual && (
          <p className={styles.warning}>
            Shopify recorded $0 for the merchandise. Its original price is
            missing; removing a discount cannot recover it.
          </p>
        )}
      </section>
      <div className={styles.defaultNote}>
        <span>Default for this order</span>
        <p>{defaultPriceExplanation(order)}</p>
      </div>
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
          <legend>How should we count it?</legend>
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
                <small>{option.explanation}</small>
              </span>
              {option.mode === order.activeMode && (
                <em>
                  {order.activeMode === "default" ? "Current default" : "Saved"}
                </em>
              )}
            </label>
          ))}
        </fieldset>
        {mode === "manual_amount" && (
          <label className={styles.field}>
            Confirmed merchandise total ({order.currency ?? "USD"})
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
              Excludes shipping and tax. Applied on{" "}
              {order.manualDate
                ? formatDate(order.manualDate)
                : "the original order date"}
              .
            </small>
          </label>
        )}
        {mode !== "default" && (
          <label className={styles.field}>
            Why / source
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="e.g. Invoice 123 confirms the merchandise amount"
              minLength={3}
              maxLength={500}
              required
              disabled={!order.canEdit || saving || conflict}
            />
            <small>Required for a decision that replaces the default.</small>
          </label>
        )}
        <section className={styles.impact} aria-label="Sales impact preview">
          {data.orders.some((item) => item.missingPrice) && (
            <p className={styles.muted}>
              Totals use known amounts. Missing merchandise prices are not
              estimated.
            </p>
          )}
          <div className={styles.sectionTitle}>
            <h4>{dirty ? "Preview before saving" : "Currently counted"}</h4>
            <span className={dirty ? styles.unsaved : styles.saved}>
              {dirty
                ? "Not saved"
                : order.activeMode === "default"
                  ? "Current default"
                  : "Saved"}
            </span>
          </div>
          <p className={styles.muted}>
            {periodLabel} · {formatDate(filters.start)} –{" "}
            {formatDate(filters.end)}
          </p>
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
              <dt>+ Shopify shipping</dt>
              <dd>{money(order.shipping)}</dd>
            </div>
            <div className={styles.equationTotal}>
              <dt>= Order counted in {periodLabel}</dt>
              <dd>{money(preview)}</dd>
            </div>
          </dl>
          {manual && mode === "default" && (
            <p className={styles.warning}>
              {dirty && !order.missingPrice
                ? "Saving this reopens the missing-price flag. "
                : ""}
              Only known sales are counted; the merchandise amount remains
              unresolved.
            </p>
          )}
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
          <p className={styles.delta}>
            {difference === null
              ? "The exact change is unavailable while history or prices are incomplete."
              : `${difference > 0 ? "+" : ""}${money(difference)} ${difference === 0 ? "change to sales in this period" : "to this period’s order, channel and overall sales"}`}
          </p>
          {outside && (
            <p className={styles.warning}>
              This decision also changes sales outside {periodLabel}. See dates
              below.
            </p>
          )}
        </section>
        <details className={styles.details}>
          <summary>Dates, returns & what is included</summary>
          <p>
            The receipt shows the original purchase. Sales below follow the
            dates of sales, edits and reversals, so they can differ from the
            receipt. The adjustment changes dashboard reporting only; Shopify
            stays unchanged. Captured shipping is included. Taxes are excluded.
          </p>
          {order.hasChanges && (
            <p>
              This order has later changes or returns. These remain part of the
              calculation.
            </p>
          )}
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
          {order.savedSource && <p>Saved source: {order.savedSource}</p>}
        </details>
        {!order.canEdit && (
          <p className={styles.warning}>
            This order needs a financial review before its pricing can be
            changed.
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
          <span>
            {dirty
              ? "Changes apply only when you save."
              : order.activeMode === "default"
                ? "The default is applied automatically."
                : "You’re viewing the saved decision."}
          </span>
          <button type="submit" disabled={!ready}>
            {saving ? "Saving…" : "Save decision"}
          </button>
        </div>
      </form>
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
  const [data, setData] = useState<OrderPricingResponse | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<"all" | "missing">(initialFilter);
  const [channel, setChannel] = useState<BusinessChannel | "all">(
    initialChannel,
  );
  const [selected, setSelected] = useState(initialOrderId ?? "");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const key = salesQuery(filters).toString();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    heading.current?.focus({ preventScroll: true });
  }, [key]);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    getOrderPricing(filters, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setData(body);
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error ? caught.message : "Unable to load orders.",
          );
      });
    return () => controller.abort();
    // The serialized key includes every filter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retry]);
  const orders = (data?.orders ?? []).filter(
    (order) =>
      (scope === "all" || order.missingPrice) &&
      (channel === "all" || order.channel === channel) &&
      `${order.number} ${order.customer}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const order =
    orders.find((candidate) => candidate.id === selected) ?? orders[0];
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
          <p>See the receipt. Choose what counts. Preview the impact.</p>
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
          <button
            className={styles.textButton}
            onClick={() => setRetry((n) => n + 1)}
          >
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
                  onChange={(event) =>
                    setScope(event.target.value as "all" | "missing")
                  }
                  disabled={saving}
                >
                  <option value="all">Discounts & missing prices</option>
                  <option value="missing">Missing prices only</option>
                </select>
              </label>
              <label>
                Channel
                <select
                  value={channel}
                  onChange={(event) =>
                    setChannel(event.target.value as BusinessChannel | "all")
                  }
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
                    {item.pricingStale
                      ? "Decision needs review"
                      : item.missingPrice
                        ? "Missing original price"
                        : item.activeMode !== "default"
                          ? "Saved override"
                          : item.defaultMode === "restore_discount"
                            ? "Full discount restored"
                            : "Discount deducted"}
                  </small>
                </button>
              ))}
            </div>
          </aside>
          {order ? (
            <OrderReceipt
              key={`${retry}:${order.id}:${order.expectedToken}`}
              order={order}
              data={data}
              filters={filters}
              periodLabel={periodLabel}
              onSaving={setSaving}
              onReload={() => setRetry((n) => n + 1)}
              onSaved={() => {
                setSuccess(`${order.number} saved. Sales updated.`);
                setSelected(order.id);
                if (scope === "missing") setScope("all");
                setRetry((n) => n + 1);
                onSaved();
              }}
            />
          ) : (
            <div className={styles.empty}>
              <h3>No orders to review</h3>
              <p>
                {search
                  ? "Try another order number or customer."
                  : "No discounted or missing-price orders match these filters."}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
