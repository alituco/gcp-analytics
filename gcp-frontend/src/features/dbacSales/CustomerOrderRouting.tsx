import { useEffect, useState } from "react";
import { channelLabel } from "./channelMapping";
import { CustomerMappingError } from "./customerMappingApi";
import {
  getCustomerOrderRouting,
  saveCustomerOrderRouting,
  type CustomerOrderRoutingData,
  type OrderRoutingMode,
  type OrderRoutingChannel,
} from "./customerOrderRoutingApi";
import { reviewActor } from "./workbookReviewPresentation";
import { formatDate, formatMoney } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./Customers.module.css";

const channels: OrderRoutingChannel[] = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
];
const money = (value: number | null, currency: string | null) =>
  value === null ? "Unavailable" : formatMoney(value, currency ?? "USD");
const savedTime = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Chicago",
  }).format(new Date(value));

function decisionLabel(event: CustomerOrderRoutingData["history"][number]) {
  if (event.mode === "channel")
    return `Sales moved to ${event.channel ? channelLabel(event.channel) : "a chosen channel"}`;
  if (event.mode === "customer") return "Following customer mapping";
  if (event.mode === "exclude") return "Not counted in sales";
  if (event.mode === "restore") return "Exclusion undone; flag reopened";
  return event.mode === "include"
    ? "Counted in sales"
    : "Returned to automatic sales rules";
}

export function CustomerOrderRouting({
  orderId,
  onBack,
  onSaved,
  backLabel = "← Back to customer",
}: {
  orderId: string;
  onBack: () => void;
  onSaved: () => void;
  backLabel?: string;
}) {
  const [data, setData] = useState<CustomerOrderRoutingData | null>(null);
  const [mode, setMode] = useState<OrderRoutingMode>("customer");
  const [channel, setChannel] = useState<OrderRoutingChannel | "">("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getCustomerOrderRouting(orderId, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        setData(body);
        setMode(body.routing.mode);
        setChannel(
          channels.includes(body.routing.channel as OrderRoutingChannel)
            ? (body.routing.channel as OrderRoutingChannel)
            : "",
        );
        setReason("");
        setConflict(false);
        setError("");
        setLoading(false);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setError(
          caught instanceof Error ? caught.message : "Unable to load order.",
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [orderId, retry]);
  const reload = (
    <button
      type="button"
      className={styles.link}
      onClick={() => setRetry((value) => value + 1)}
    >
      Reload order
    </button>
  );
  if (!data)
    return (
      <section>
        <button className={styles.back} onClick={onBack}>
          {backLabel}
        </button>
        {error ? (
          <p className={styles.error} role="alert">
            {error} {reload}
          </p>
        ) : (
          <Skeleton width="100%" height={240} />
        )}
      </section>
    );
  const { order, routing } = data;
  const scenario =
    mode === "channel"
      ? channel
        ? routing.scenarios[channel]
        : null
      : routing.scenarios[mode];
  const changed =
    mode !== routing.mode ||
    (mode === "channel" && channel !== routing.channel) ||
    (mode === "customer" && data.mode !== "default");
  const ready =
    !loading &&
    !saving &&
    !conflict &&
    changed &&
    !!scenario &&
    reason.trim().length >= 3 &&
    reason.trim().length <= 500 &&
    (!scenario.included || data.canInclude);
  const inheritedLabel = [
    routing.inherited.accountName,
    channelLabel(routing.inherited.channel),
  ]
    .filter(Boolean)
    .join(" → ");
  return (
    <section
      className={styles.orderReview}
      aria-label={`Review ${order.number}`}
    >
      <button className={styles.back} disabled={saving} onClick={onBack}>
        {backLabel}
      </button>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{order.number}</h2>
          <p>
            {order.customer} · {formatDate(order.date)}
          </p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      <div className={styles.counted}>
        <span>
          {data.state === "included"
            ? `Currently: ${channelLabel(order.channel)}`
            : "Currently: Not counted in sales"}
        </span>
        <strong>{money(order.currentSales, order.currency)}</strong>
        <small>
          {data.state === "excluded"
            ? "This order contributes $0 to all sales channels."
            : routing.channel
              ? "Channel chosen for this order."
              : data.mode === "include"
                ? "Saved order decision: count this sale."
                : routing.inherited.customerMapping
                  ? `Follows ${order.customer}’s mapping${routing.inherited.accountName ? ` to ${routing.inherited.accountName}` : ""}.`
                  : "Uses automatic channel rules."}
        </small>
      </div>
      <div className={styles.reviewColumns}>
        <section className={styles.receipt}>
          <h3>Receipt</h3>
          <div className={styles.receiptItems}>
            {order.items.map((item) => (
              <div key={item.id}>
                <span>
                  {item.title}
                  <small>
                    Qty {item.quantity ?? "—"} · Original{" "}
                    {money(item.gross, order.currency)} · Discount{" "}
                    {money(item.discount, order.currency)}
                  </small>
                </span>
                <strong>{money(item.net, order.currency)}</strong>
              </div>
            ))}
          </div>
          <dl>
            <div>
              <dt>Merchandise after discounts & reversals</dt>
              <dd>{money(order.netMerchandise, order.currency)}</dd>
            </div>
            <div>
              <dt>Reporting adjustment</dt>
              <dd>{money(order.currentAdjustment, order.currency)}</dd>
            </div>
            <div>
              <dt>Shipping</dt>
              <dd>{money(order.shipping, order.currency)}</dd>
            </div>
          </dl>
          <p className={styles.muted}>Shipping included · tax excluded</p>
          {order.missingPrice && (
            <p className={styles.error}>
              Original merchandise price is missing. Only known amounts can be
              counted.
            </p>
          )}
        </section>
        <form
          className={styles.orderDecision}
          aria-label="Order sales destination"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            setSaving(true);
            setError("");
            try {
              await saveCustomerOrderRouting(
                data,
                mode,
                channel || "ecomm",
                reason,
              );
              onSaved();
            } catch (caught) {
              setError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to save changes.",
              );
              setConflict(
                caught instanceof CustomerMappingError && caught.status === 409,
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <h3>Where should this order’s sales go?</h3>
          <fieldset
            disabled={loading || saving || conflict}
            className={styles.choices}
            aria-label="Sales destination"
          >
            <label data-selected={mode === "customer"}>
              <input
                type="radio"
                name="order-destination"
                checked={mode === "customer"}
                onChange={() => setMode("customer")}
              />
              <span>
                <strong>Follow customer mapping</strong>
                <small>
                  {inheritedLabel}
                  {routing.inherited.customerMapping ? "" : " (automatic)"}
                </small>
                {!routing.scenarios.customer.included && (
                  <small>
                    Historical decision: this order stays out of sales.
                  </small>
                )}
              </span>
              {routing.mode === "customer" && data.mode === "default" && (
                <em>Current</em>
              )}
            </label>
            <label data-selected={mode === "channel"}>
              <input
                type="radio"
                name="order-destination"
                checked={mode === "channel"}
                onChange={() => setMode("channel")}
                disabled={!data.canInclude}
              />
              <span>
                <strong>Choose a channel for this order</strong>
                <small>
                  Count this sale here. Other orders keep their mapping.
                </small>
              </span>
              {routing.mode === "channel" && <em>Current</em>}
            </label>
            {mode === "channel" && (
              <div className={styles.routingChannel}>
                <label htmlFor="order-sales-channel">
                  Channel for this order
                </label>
                <select
                  id="order-sales-channel"
                  value={channel}
                  onChange={(event) =>
                    setChannel(event.target.value as OrderRoutingChannel)
                  }
                  disabled={!data.canInclude}
                >
                  <option value="" disabled>
                    Select a channel
                  </option>
                  {channels.map((value) => (
                    <option key={value} value={value}>
                      {channelLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className={styles.routingExclusion}>
              <label data-selected={mode === "exclude"}>
                <input
                  type="radio"
                  name="order-destination"
                  checked={mode === "exclude"}
                  onChange={() => setMode("exclude")}
                />
                <span>
                  <strong>Don’t count this order in sales</strong>
                  <small>
                    For tests, duplicates or orders that should not count. $0 in
                    every channel.
                  </small>
                </span>
                {routing.mode === "exclude" && <em>Current</em>}
              </label>
            </div>
          </fieldset>
          {!data.canInclude && (
            <p className={styles.error}>
              Complete financial history is required before counting this order.
            </p>
          )}
          <section className={styles.preview} aria-label="Order sales preview">
            <h4>{changed ? "Preview before saving" : "Current sales"}</h4>
            {!scenario ? (
              <p>Select a channel to see where this sale will count.</p>
            ) : (
              <>
                {scenario.impacts.map((period) => (
                  <div key={period.key}>
                    <p>
                      FY{period.year} · P{period.number}
                    </p>
                    <table>
                      <thead>
                        <tr>
                          <th>Channel</th>
                          <th>Now</th>
                          <th>After save</th>
                        </tr>
                      </thead>
                      <tbody>
                        {period.channels.map((row) => (
                          <tr key={row.channel}>
                            <td>{channelLabel(row.channel)}</td>
                            <td>{money(row.before, order.currency)}</td>
                            <td>{money(row.after, order.currency)}</td>
                          </tr>
                        ))}
                        <tr className={styles.routingTotal}>
                          <td>All channels</td>
                          <td>{money(period.totalBefore, order.currency)}</td>
                          <td>{money(period.totalAfter, order.currency)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                ))}
                {mode !== "exclude" &&
                  data.state === "included" &&
                  scenario.included &&
                  scenario.impacts.some(
                    (period) =>
                      period.totalBefore !== null &&
                      period.totalAfter !== null &&
                      period.totalBefore !== period.totalAfter,
                  ) && (
                    <p>
                      The total changes because this channel uses different
                      pricing rules.
                    </p>
                  )}
              </>
            )}
            <p>
              Only this order and its returns change. The customer mapping stays
              the same.
            </p>
          </section>
          <label className={styles.reason}>
            Reason
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              minLength={3}
              maxLength={500}
              required
              disabled={saving || conflict || loading}
              placeholder="Why are you changing this order?"
            />
          </label>
          {error && (
            <p className={styles.error} role="alert">
              {error} {conflict && reload}
            </p>
          )}
          <div className={styles.actions}>
            <span>Nothing changes until you save.</span>
            <button className={styles.primary} disabled={!ready} type="submit">
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </div>
      <details className={styles.history}>
        <summary>Decision history</summary>
        {data.history.length ? (
          [...data.history]
            .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
            .map((event) => (
              <div key={event.id}>
                <strong>{decisionLabel(event)}</strong>
                <span>{event.reason}</span>
                <small>
                  {reviewActor(event.actor)} · {savedTime(event.savedAt)} CT
                </small>
              </div>
            ))
        ) : (
          <p>No saved order decisions.</p>
        )}
        {data.historyHasMore && <p>Showing the latest 1,000 decisions.</p>}
      </details>
    </section>
  );
}
