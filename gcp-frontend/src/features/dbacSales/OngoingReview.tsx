import { useEffect, useState } from "react";
import { Skeleton } from "./LoadingSkeleton";
import {
  CHANNELS,
  channelLabel,
  type ChannelAssignment,
  type ChannelPreview,
} from "./channelMapping";
import { channelApi } from "./channelApi";
import type { BusinessChannel } from "./types";
import {
  ongoingReviewApi,
  OngoingReviewError,
  type OngoingOrderReviewData,
  type OngoingReviewResponse,
  type OngoingReviewState,
} from "./ongoingReviewApi";
import { formatDate, formatMoney } from "./utils";
import styles from "./OngoingReview.module.css";

type Props = {
  onChanged: () => void;
  onMapCustomer: (customerId: string | null, orderNumber: string) => void;
  onCountChange?: (pending: number) => void;
};

function actorName(actor: OngoingOrderReviewData["history"][number]["actor"]) {
  return actor.name || actor.email || `User ${actor.id}`;
}
function timestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "America/Chicago",
      }).format(date);
}

export function OngoingReview({
  onChanged,
  onMapCustomer,
  onCountChange,
}: Props) {
  const [data, setData] = useState<OngoingReviewResponse | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [status, setStatus] = useState<OngoingReviewState>("pending");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    ongoingReviewApi
      .list(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setData(response);
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load reviews.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (data) onCountChange?.(data.pendingCount);
  }, [data, onCountChange]);

  const periods = (data?.periods ?? [])
    .map((period) => ({
      ...period,
      orders: period.orders.filter((order) => order.state === status),
    }))
    .filter((period) => period.orders.length > 0)
    .sort((a, b) => b.start.localeCompare(a.start));
  const openKey = expanded ?? periods[0]?.key;

  if (orderId)
    return (
      <OngoingOrderReview
        orderId={orderId}
        onBack={() => setOrderId(null)}
        onMapCustomer={onMapCustomer}
        onSaved={() => {
          setRefresh((value) => value + 1);
          onChanged();
        }}
      />
    );

  return (
    <section className={styles.page} aria-label="New order flags">
      <div className={styles.heading}>
        <div>
          <h2>New orders</h2>
          <p>Unmapped orders and large E-commerce purchases</p>
        </div>
        <span className={styles.cutoff}>From Oct 3, 2026</span>
      </div>
      <div className={styles.toolbar}>
        <div className={styles.filters} aria-label="Review status">
          <button
            type="button"
            aria-pressed={status === "pending"}
            onClick={() => {
              setStatus("pending");
              setExpanded(null);
            }}
          >
            Needs review{data ? ` · ${data.pendingCount}` : ""}
          </button>
          <button
            type="button"
            aria-pressed={status === "reviewed"}
            onClick={() => {
              setStatus("reviewed");
              setExpanded(null);
            }}
          >
            Reviewed{data ? ` · ${data.reviewedCount}` : ""}
          </button>
        </div>
        <p>Flags do not change sales.</p>
      </div>
      {error && (
        <p role="alert" className={styles.warning}>
          {error}{" "}
          <button
            type="button"
            className={styles.textButton}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Try again
          </button>
        </p>
      )}
      {busy ? (
        <div className={styles.loading} aria-label="Loading new order flags">
          {[1, 2, 3].map((row) => (
            <div key={row}>
              <Skeleton width={180} height={20} />
              <Skeleton height={70} />
            </div>
          ))}
        </div>
      ) : error ? null : periods.length === 0 ? (
        <p className={styles.empty}>
          {status === "pending"
            ? "No new orders need review."
            : "No new orders have been reviewed yet."}
        </p>
      ) : (
        periods.map((period) => (
          <section key={period.key} className={styles.period}>
            <button
              type="button"
              className={styles.periodHeading}
              aria-expanded={openKey === period.key}
              aria-controls={`ongoing-period-${period.key}`}
              onClick={() =>
                setExpanded(openKey === period.key ? "" : period.key)
              }
            >
              <span>
                <strong>
                  FY{period.year} · P{period.number}
                </strong>
                <small>
                  {formatDate(period.start)} – {formatDate(period.end)}
                </small>
              </span>
              <span className={styles.periodCount}>
                {period.orders.length}{" "}
                {status === "pending" ? "flags" : "reviewed"}
                <span aria-hidden="true">
                  {openKey === period.key ? "−" : "+"}
                </span>
              </span>
            </button>
            {openKey === period.key && (
              <div id={`ongoing-period-${period.key}`}>
                {period.orders.map((order) => (
                  <button
                    type="button"
                    key={order.id}
                    className={styles.orderRow}
                    onClick={() => {
                      setExpanded(period.key);
                      setOrderId(order.id);
                    }}
                  >
                    <span className={styles.orderIdentity}>
                      <strong>
                        {order.number} · {order.customer}
                      </strong>
                      <small>
                        {formatDate(order.date)}
                        {order.decision
                          ? ` · Reviewed by ${actorName(order.decision.actor)}`
                          : order.rule === "category_review"
                            ? " · Channel needs review"
                            : " · No customer mapping · products over $200 before discounts"}
                      </small>
                    </span>
                    <span className={styles.rowAmounts}>
                      <span>
                        <strong>
                          {formatMoney(order.merchandiseValue, order.currency)}
                        </strong>
                        <small>Products before discounts</small>
                      </span>
                      <span>
                        <strong>
                          {formatMoney(order.sales, order.currency)}
                        </strong>
                        <small>Counted in sales</small>
                      </span>
                    </span>
                    <span className={styles.openOrder}>Review →</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ))
      )}
    </section>
  );
}

function OngoingOrderReview({
  orderId,
  onBack,
  onSaved,
  onMapCustomer,
}: Pick<Props, "onMapCustomer"> & {
  orderId: string;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<OngoingOrderReviewData | null>(null);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [success, setSuccess] = useState("");
  const [note, setNote] = useState("");
  const [assigning, setAssigning] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    ongoingReviewApi
      .order(orderId, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) {
          setData(response);
          setConflict(false);
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(
            caught instanceof Error ? caught.message : "Unable to load order.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [orderId, refresh]);

  const save = async () => {
    if (!data || busy || saving || conflict || !data.eligible) return;
    setSaving(true);
    setError("");
    setSuccess("");
    const mode = data.state === "pending" ? "dismiss" : "reopen";
    const reason =
      mode === "reopen"
        ? "Reopened for review"
        : data.order.channel === "ecomm"
          ? "Confirmed E-commerce order"
          : "Acknowledged category review flag";
    try {
      await ongoingReviewApi.save(
        data,
        mode,
        note.trim() ? `${reason}: ${note.trim()}` : reason,
      );
      setSuccess(
        mode === "dismiss"
          ? "Reviewed. Sales unchanged."
          : "Flag reopened. Sales unchanged.",
      );
      setNote("");
      setRefresh((value) => value + 1);
      onSaved();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save review.",
      );
      setConflict(
        caught instanceof OngoingReviewError && caught.status === 409,
      );
    } finally {
      setSaving(false);
    }
  };
  const disabled = busy || saving || conflict;

  return (
    <section className={styles.page} aria-label="Review new order">
      <button
        className={styles.back}
        type="button"
        disabled={saving}
        onClick={onBack}
      >
        ← Back to new orders
      </button>
      <h1 className={styles.title}>Review order</h1>
      {busy && !data ? (
        <div className={styles.loading} aria-label="Loading order receipt">
          <Skeleton width={180} height={36} />
          <Skeleton width={260} height={20} />
          <Skeleton height={78} />
          <Skeleton height={320} />
        </div>
      ) : data ? (
        <>
          <div className={styles.identity}>
            <div>
              <p>
                {formatDate(data.order.date)} ·{" "}
                {channelLabel(data.order.channel)}
              </p>
              <h2>{data.order.number}</h2>
              <h3>{data.order.customer}</h3>
              {data.order.customerId && (
                <small>Customer ID {data.order.customerId}</small>
              )}
            </div>
            <a href={data.order.shopifyUrl} target="_blank" rel="noreferrer">
              Open in Shopify ↗
            </a>
          </div>
          <div className={styles.statusLine}>
            <span
              className={
                data.state === "pending" ? styles.pending : styles.reviewed
              }
            >
              {data.state === "pending" ? "Needs review" : "Reviewed"}
            </span>
            {data.order.paymentStatus && (
              <span>{data.order.paymentStatus.replaceAll("_", " ")}</span>
            )}
            {data.order.fulfillmentStatus && (
              <span>{data.order.fulfillmentStatus.replaceAll("_", " ")}</span>
            )}
            {data.order.cancelledAt && (
              <span>Cancelled {formatDate(data.order.cancelledAt)}</span>
            )}
          </div>
          <section
            className={styles.counted}
            aria-label="Currently counted in sales"
          >
            <div>
              <span>
                Currently counted in {channelLabel(data.order.channel)}
              </span>
              <strong>
                {formatMoney(data.order.currentSales, data.order.currency)}
              </strong>
            </div>
            <p>
              Shipping included · tax excluded. This flag does not change sales.
            </p>
          </section>
          <div className={styles.columns}>
            <OrderReceipt order={data.order} />
            <section className={styles.actions} aria-label="Resolve order flag">
              <h3>Does this order need a mapping?</h3>
              {!data.eligible && (
                <p className={styles.warning}>
                  {data.reason === "financial_history_incomplete"
                    ? "Financial history is incomplete. Review is unavailable until it is recovered."
                    : "This order no longer meets the flag rule. Its mapping or order data has changed."}
                </p>
              )}
              {data.stale && data.eligible && (
                <p className={styles.warning}>
                  Order changed since its last review.
                </p>
              )}
              {assigning ? (
                <OrderAssignment
                  order={data.order}
                  disabled={busy || conflict}
                  onSaving={setSaving}
                  onCancel={() => setAssigning(false)}
                  onSaved={() => {
                    onSaved();
                    onBack();
                  }}
                />
              ) : data.state === "pending" ? (
                <>
                  <p>
                    {data.rule === "category_review"
                      ? "Channel needs review"
                      : "No customer mapping · products over $200 before discounts"}
                  </p>
                  <button
                    type="button"
                    className={styles.mappingAction}
                    disabled={
                      disabled ||
                      !(data.canMapCustomer ?? !!data.order.customerId)
                    }
                    onClick={() =>
                      onMapCustomer(data.order.customerId, data.order.number)
                    }
                  >
                    <strong>Link customer to a company</strong>
                    <small>
                      Choose the channel for this customer’s orders.
                    </small>
                    <span aria-hidden="true">→</span>
                  </button>
                  {!(data.canMapCustomer ?? !!data.order.customerId) && (
                    <p className={styles.caption}>
                      No captured customer profile. Assign this order instead.
                    </p>
                  )}
                  <button
                    type="button"
                    className={styles.mappingAction}
                    disabled={disabled}
                    onClick={() => setAssigning(true)}
                  >
                    <strong>Assign this order only</strong>
                    <small>
                      Choose a channel without changing other orders.
                    </small>
                    <span aria-hidden="true">→</span>
                  </button>
                </>
              ) : (
                data.decision && (
                  <p className={styles.lastDecision}>
                    Reviewed by {actorName(data.decision.actor)} ·{" "}
                    {timestamp(data.decision.savedAt)}
                  </p>
                )
              )}
              {!assigning && (
                <>
                  <label className={styles.field}>
                    Note (optional)
                    <textarea
                      rows={2}
                      value={note}
                      maxLength={400}
                      disabled={disabled || !data.eligible}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="Context for the next reviewer"
                    />
                  </label>
                  <button
                    className={styles.primary}
                    type="button"
                    disabled={disabled || !data.eligible}
                    onClick={() => void save()}
                  >
                    {saving
                      ? "Saving…"
                      : data.state === "reviewed"
                        ? "Reopen flag"
                        : data.order.channel === "ecomm"
                          ? "Keep as E-commerce"
                          : "Dismiss flag"}
                  </button>
                  <p className={styles.caption}>
                    {data.state === "pending"
                      ? "Dismisses this flag only. Future orders are reviewed separately."
                      : "Returns this order to Needs review."}
                  </p>
                  <p className={styles.noChange}>Sales stay unchanged.</p>
                </>
              )}
              {success && (
                <p role="status" className={styles.success}>
                  {success}
                </p>
              )}
              {error && (
                <p role="alert" className={styles.warning}>
                  {error}{" "}
                  {conflict && (
                    <button
                      className={styles.textButton}
                      type="button"
                      onClick={() => setRefresh((value) => value + 1)}
                    >
                      Reload order
                    </button>
                  )}
                </p>
              )}
            </section>
          </div>
          <section className={styles.history} aria-label="Review history">
            <h3>Review history</h3>
            {data.historyHasMore && (
              <p>Showing the latest {data.history.length} decisions.</p>
            )}
            {data.history.length === 0 ? (
              <p>No decisions yet.</p>
            ) : (
              <ol>
                {data.history.map((event) => (
                  <li key={event.id}>
                    <div>
                      <strong>
                        {event.mode === "dismiss"
                          ? "Flag dismissed"
                          : "Flag reopened"}
                      </strong>
                      <time dateTime={event.savedAt}>
                        {timestamp(event.savedAt)} CT
                      </time>
                    </div>
                    <p>
                      {actorName(event.actor)} · {event.reason}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      ) : (
        <p role="alert" className={styles.warning}>
          {error}{" "}
          <button
            className={styles.textButton}
            type="button"
            onClick={() => setRefresh((value) => value + 1)}
          >
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

function OrderAssignment({
  order,
  disabled,
  onSaving,
  onCancel,
  onSaved,
}: {
  order: OngoingOrderReviewData["order"];
  disabled: boolean;
  onSaving: (value: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [channel, setChannel] = useState<BusinessChannel | "">("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<ChannelPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const assignment: ChannelAssignment = {
    target: "order",
    orderId: order.id,
    channel: channel || null,
    reason: reason.trim(),
  };
  const key = JSON.stringify(assignment);
  useEffect(() => setPreview(null), [key]);
  const ready =
    !disabled && !busy && channel !== "" && reason.trim().length >= 3;
  const run = async () => {
    if (!ready) return;
    setBusy(true);
    onSaving(true);
    setError("");
    try {
      if (preview) {
        await channelApi.save(assignment, preview);
        onSaved();
      } else {
        setPreview(await channelApi.preview(assignment));
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save mapping.",
      );
      setPreview(null);
    } finally {
      setBusy(false);
      onSaving(false);
    }
  };
  return (
    <form
      className={styles.assignment}
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <h4>Assign {order.number} only</h4>
      <label className={styles.field}>
        Channel
        <select
          value={channel}
          disabled={busy || disabled}
          onChange={(event) =>
            setChannel(event.target.value as BusinessChannel | "")
          }
          required
        >
          <option value="">Choose a channel</option>
          {CHANNELS.filter((value) => value !== "unclassified").map((value) => (
            <option value={value} key={value}>
              {channelLabel(value)}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Reason
        <input
          value={reason}
          disabled={busy || disabled}
          onChange={(event) => setReason(event.target.value)}
          minLength={3}
          maxLength={450}
          required
          placeholder="Why this order belongs here"
        />
      </label>
      {preview && (
        <div className={styles.preview} role="status">
          <strong>
            {channelLabel(order.channel)} → {channelLabel(channel || null)}
          </strong>
          <p>Only {order.number} changes. Other orders keep their mapping.</p>
          {channel === "fh_roasted" && (
            <p>FH Roasted pricing rules will apply.</p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className={styles.warning}>
          {error}
        </p>
      )}
      <button className={styles.primary} type="submit" disabled={!ready}>
        {busy ? "Saving…" : preview ? "Save order mapping" : "Preview mapping"}
      </button>
      <button
        className={styles.textButton}
        type="button"
        disabled={busy}
        onClick={onCancel}
      >
        Cancel
      </button>
    </form>
  );
}

function OrderReceipt({ order }: { order: OngoingOrderReviewData["order"] }) {
  const money = (value: number | null | undefined) =>
    formatMoney(value, order.currency);
  return (
    <section className={styles.receipt} aria-label="Order receipt">
      <div className={styles.receiptHeading}>
        <h3>Order receipt</h3>
        <span>Shopify data</span>
      </div>
      <div className={styles.items}>
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Qty</th>
              <th>Original</th>
              <th>Discount</th>
              <th>Net</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => (
              <tr key={item.id}>
                <td>{item.title}</td>
                <td data-label="Qty">{item.quantity ?? "—"}</td>
                <td data-label="Original">{money(item.gross)}</td>
                <td data-label="Discount">
                  {money(item.discount === null ? null : -item.discount)}
                </td>
                <td data-label="Net">{money(item.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!order.items.length && (
        <p className={styles.caption}>No item details captured.</p>
      )}
      <dl className={styles.amounts}>
        <div>
          <dt>Products before discounts</dt>
          <dd>{money(order.grossSales)}</dd>
        </div>
        <div>
          <dt>Discounts</dt>
          <dd>{money(order.discounts === null ? null : -order.discounts)}</dd>
        </div>
        <div>
          <dt>Sales reversals</dt>
          <dd>{money(order.refunds === null ? null : -order.refunds)}</dd>
        </div>
        <div>
          <dt>Net products</dt>
          <dd>{money(order.netMerchandise)}</dd>
        </div>
        {order.currentAdjustment !== undefined &&
          order.currentAdjustment !== 0 && (
            <div>
              <dt>Pricing adjustment</dt>
              <dd>{money(order.currentAdjustment)}</dd>
            </div>
          )}
        <div>
          <dt>Shipping</dt>
          <dd>{money(order.shipping)}</dd>
        </div>
        <div className={styles.sum}>
          <dt>Currently counted in sales</dt>
          <dd>{money(order.currentSales)}</dd>
        </div>
      </dl>
      {order.financialComplete === false && (
        <p className={styles.warning}>
          Financial history is incomplete. Missing amounts are not treated as
          zero.
        </p>
      )}
    </section>
  );
}
