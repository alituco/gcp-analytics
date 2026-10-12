import { useEffect, useRef, useState } from "react";
import {
  getWorkbookOrderReview,
  saveWorkbookOrderReview,
  WorkbookReviewError,
  type WorkbookOrderReviewData,
  type WorkbookReviewMode,
} from "./workbookReviewApi";
import {
  reviewActor,
  reviewImpact,
  reviewReason,
  reviewSignals,
  WORKBOOK_REVIEW_REASONS,
  type WorkbookReviewReason,
} from "./workbookReviewPresentation";
import { PRICING_CHANNEL_LABELS } from "./pricingPresentation";
import { formatDate, formatMoney } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./WorkbookOrderReview.module.css";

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
function Decision({
  data,
  onSaved,
  onReload,
  onSaving,
  loading,
}: {
  data: WorkbookOrderReviewData;
  onSaved: () => void;
  onReload: () => void;
  onSaving: (value: boolean) => void;
  loading: boolean;
}) {
  const { order } = data;
  const [mode, setMode] = useState<WorkbookReviewMode>(
    data.state === "included" ? "include" : "exclude",
  );
  const [reason, setReason] = useState<WorkbookReviewReason | "">("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const previousToken = useRef(data.expectedToken);
  const reloadRequested = useRef(false);
  useEffect(() => {
    if (
      data.expectedToken !== previousToken.current ||
      reloadRequested.current
    ) {
      reloadRequested.current = false;
      previousToken.current = data.expectedToken;
      setConflict(false);
      setError(
        "Order reloaded. Your unsaved decision is preserved; check the updated impact before saving.",
      );
    }
  }, [data]);
  const channel = PRICING_CHANNEL_LABELS[order.channel];
  const money = (value: number | null) =>
    value === null ? "Unavailable" : formatMoney(value, order.currency);
  const reasonText = reviewReason(reason, note);
  const ready =
    !saving &&
    !loading &&
    !conflict &&
    !data.activeManualOverride &&
    reasonText.length >= 3 &&
    reasonText.length <= 500 &&
    (mode !== "include" || data.canInclude);
  const changing =
    mode === "reopen" ||
    (mode === "include"
      ? data.state !== "included"
      : data.state === "included");
  const signals = reviewSignals(order);
  const placedPeriod = data.impacts.find(
    (period) => period.start <= order.date && period.end >= order.date,
  );
  const receiptAmount =
    order.netMerchandise === null ||
    order.shipping === null ||
    order.currentAdjustment === null
      ? null
      : (Math.round(order.netMerchandise * 100) +
          Math.round(order.shipping * 100) +
          Math.round(order.currentAdjustment * 100)) /
        100;
  const shippingOnly =
    order.netMerchandise === 0 &&
    order.currentAdjustment === 0 &&
    order.shipping !== null &&
    order.shipping > 0 &&
    receiptAmount === order.shipping;
  return (
    <>
      <div className={styles.identity}>
        <div>
          <p>
            {channel} · {formatDate(order.date)}
            {placedPeriod
              ? ` · FY${placedPeriod.year} P${placedPeriod.number}`
              : ""}
          </p>
          <h2>{order.number}</h2>
          <h3>{order.customer}</h3>
          {order.customerId && <small>Customer ID {order.customerId}</small>}
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      <div className={styles.statusLine}>
        <span
          className={
            data.state === "pending" ? styles.pending : styles.resolved
          }
        >
          {data.state === "pending"
            ? "Needs review"
            : data.state === "included"
              ? "Resolved · Included"
              : "Resolved · Excluded"}
        </span>
        <span>
          {(order.paymentStatus ?? "Payment unknown").replaceAll("_", " ")}
        </span>
        <span>
          {(order.fulfillmentStatus ?? "Fulfillment unknown").replaceAll(
            "_",
            " ",
          )}
        </span>
        {order.cancelledAt && (
          <span className={styles.alert}>
            Cancelled {formatDate(order.cancelledAt.slice(0, 10))}
          </span>
        )}
      </div>
      <p className={styles.flag}>
        Known {channel} customer · order is absent from the workbook.
      </p>
      {signals.length > 0 && (
        <div className={styles.signals}>
          {signals.map((signal) => (
            <span key={signal}>{signal}</span>
          ))}
        </div>
      )}
      {data.stale && (
        <p className={styles.warning}>
          The order changed after its last review. It is excluded again until
          reviewed.
        </p>
      )}
      {data.activeManualOverride && (
        <p className={styles.warning}>
          This order has a saved Include/Exclude decision in Customers. Update
          it there; workbook review cannot replace it.
        </p>
      )}
      <section
        className={styles.counted}
        aria-label="Currently counted in sales"
      >
        <div>
          <span>Currently counted in sales</span>
          <strong>{money(order.currentSales)}</strong>
        </div>
        <p>
          {data.state !== "included"
            ? shippingOnly
              ? `Excluded · the ${money(order.shipping)} shipping is not counted.`
              : "This order is excluded from sales."
            : shippingOnly
              ? `All ${money(order.currentSales)} comes from shipping. Products ${money(0)}.`
              : "Included in sales across the periods below."}
        </p>
      </section>
      <div className={styles.columns}>
        <section className={styles.receipt} aria-label="Order receipt">
          <div className={styles.sectionHeading}>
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
                      {item.discount === null
                        ? "Unavailable"
                        : money(-item.discount)}
                    </td>
                    <td data-label="Net">{money(item.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!order.items.length && (
            <p className={styles.muted}>No item details captured.</p>
          )}
          <dl className={styles.amounts}>
            <div>
              <dt>Merchandise before discounts</dt>
              <dd>{money(order.grossSales)}</dd>
            </div>
            <div>
              <dt>Discounts</dt>
              <dd>
                {order.discounts === null
                  ? "Unavailable"
                  : money(-order.discounts)}
              </dd>
            </div>
            <div>
              <dt>Sales reversals</dt>
              <dd>
                {order.reversals === null
                  ? "Unavailable"
                  : money(-order.reversals)}
              </dd>
            </div>
            <div>
              <dt>Net merchandise</dt>
              <dd>{money(order.netMerchandise)}</dd>
            </div>
            <div>
              <dt>Reporting adjustment</dt>
              <dd>{money(order.currentAdjustment)}</dd>
            </div>
            <div>
              <dt>
                {shippingOnly
                  ? "Shipping · entire recorded amount"
                  : "Shipping charged"}
              </dt>
              <dd>{money(order.shipping)}</dd>
            </div>
            <div className={styles.sum}>
              <dt>Recorded sales if included</dt>
              <dd>{money(receiptAmount)}</dd>
            </div>
          </dl>
          <p className={styles.caption}>Shipping included · tax excluded</p>
          {order.missingPrice && (
            <p className={styles.warning}>
              Original merchandise price missing. Known amounts are shown.
            </p>
          )}
          {!order.financialComplete && (
            <p className={styles.warning}>
              Financial history is incomplete. Including this order is
              unavailable until it is recovered.
            </p>
          )}
          {!data.canInclude && order.financialComplete && (
            <p className={styles.warning}>
              The customer’s business category must be confirmed before this
              order can be included.
            </p>
          )}
          <details className={styles.details}>
            <summary>Original purchase</summary>
            <dl className={styles.amounts}>
              <div>
                <dt>Original merchandise</dt>
                <dd>{money(order.originalMerchandise)}</dd>
              </div>
              <div>
                <dt>Original discount</dt>
                <dd>
                  {order.originalDiscount === null
                    ? "Unavailable"
                    : money(-order.originalDiscount)}
                </dd>
              </div>
              <div>
                <dt>After original discount</dt>
                <dd>{money(order.originalNet)}</dd>
              </div>
            </dl>
            <p>
              Later edits and reversals are included in the recorded sales
              above.
            </p>
          </details>
        </section>
        <form
          className={styles.decision}
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            setSaving(true);
            onSaving(true);
            setError("");
            try {
              await saveWorkbookOrderReview(data, mode, reasonText);
              onSaved();
            } catch (caught) {
              setError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to save this review.",
              );
              setConflict(
                caught instanceof WorkbookReviewError && caught.status === 409,
              );
            } finally {
              setSaving(false);
              onSaving(false);
            }
          }}
        >
          <div className={styles.sectionHeading}>
            <h3>What should count?</h3>
            <span>
              {data.state === "pending"
                ? "Default: excluded"
                : "Saved decision"}
            </span>
          </div>
          <fieldset
            disabled={
              saving || loading || conflict || data.activeManualOverride
            }
            className={styles.choices}
          >
            <legend className={styles.srOnly}>Order decision</legend>
            <label data-selected={mode === "exclude"}>
              <input
                type="radio"
                name="workbook-decision"
                checked={mode === "exclude"}
                onChange={() => setMode("exclude")}
              />
              <span>
                <strong>Keep excluded</strong>
                <small>$0 in sales · resolve the flag</small>
              </span>
            </label>
            <label
              data-selected={mode === "include"}
              aria-disabled={!data.canInclude}
            >
              <input
                type="radio"
                name="workbook-decision"
                checked={mode === "include"}
                onChange={() => setMode("include")}
                disabled={!data.canInclude}
              />
              <span>
                <strong>Include in {channel}</strong>
                <small>Count recorded sales in their original periods</small>
              </span>
            </label>
            {data.state !== "pending" && (
              <label data-selected={mode === "reopen"}>
                <input
                  type="radio"
                  name="workbook-decision"
                  checked={mode === "reopen"}
                  onChange={() => setMode("reopen")}
                />
                <span>
                  <strong>Reopen review</strong>
                  <small>Exclude again · return to Needs review</small>
                </span>
              </label>
            )}
          </fieldset>
          <section className={styles.impact} aria-label="Decision impact">
            <div className={styles.sectionHeading}>
              <h4>{changing ? "After saving" : "Current impact"}</h4>
              <span>{changing ? "Not saved" : ""}</span>
            </div>
            <p>This order’s contribution to {channel}</p>
            <table>
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Now</th>
                  <th>After save</th>
                </tr>
              </thead>
              <tbody>
                {data.impacts.map((period) => {
                  const impact = reviewImpact(period, data.state, mode);
                  return (
                    <tr key={period.key}>
                      <td>
                        <strong>
                          FY{period.year} · P{period.number}
                        </strong>
                        <small>
                          {impact.difference === null
                            ? "Sales change unavailable"
                            : `${impact.difference > 0 ? "+" : ""}${money(impact.difference)} sales`}
                          {impact.orderDifference !== 0
                            ? ` · ${impact.orderDifference > 0 ? "+" : ""}${impact.orderDifference} order${Math.abs(impact.orderDifference) === 1 ? "" : "s"}`
                            : ""}
                        </small>
                      </td>
                      <td>{money(period.current)}</td>
                      <td>{money(impact.sales)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {data.impacts.some(
              (period) =>
                reviewImpact(period, data.state, mode).orderDifference !== 0,
            ) && (
              <p className={styles.caption}>
                Order counts also change, even when sales are $0. Average order
                value is recalculated.
              </p>
            )}
            {mode === "reopen" && (
              <p className={styles.caption}>
                This order will return to the pending flags.
              </p>
            )}
          </section>
          <label className={styles.field}>
            Reason
            <select
              value={reason}
              onChange={(event) =>
                setReason(event.target.value as WorkbookReviewReason | "")
              }
              required
              disabled={saving || loading || conflict}
            >
              <option value="">Choose a reason</option>
              {Object.entries(WORKBOOK_REVIEW_REASONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            {reason === "other"
              ? "Reason / reference"
              : "Note or reference (optional)"}
            <textarea
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={450}
              minLength={reason === "other" ? 3 : undefined}
              required={reason === "other"}
              disabled={saving || loading || conflict}
              placeholder="Optional context for the next reviewer"
            />
          </label>
          {error && (
            <p role="alert" className={styles.warning}>
              {error}
              {conflict && (
                <>
                  {" "}
                  <button
                    className={styles.textButton}
                    type="button"
                    onClick={() => {
                      reloadRequested.current = true;
                      onReload();
                    }}
                  >
                    Reload order
                  </button>
                </>
              )}
            </p>
          )}
          <div className={styles.save}>
            <span>Only this order changes.</span>
            <button type="submit" disabled={!ready}>
              {saving
                ? "Saving…"
                : mode === "reopen"
                  ? "Reopen review"
                  : "Save decision"}
            </button>
          </div>
        </form>
      </div>
      <section className={styles.history} aria-label="Decision history">
        <h3>Decision history</h3>
        {data.historyHasMore && (
          <p className={styles.muted}>
            Showing the latest {data.history.length} decisions.
          </p>
        )}
        {data.review && (
          <p className={styles.latest}>
            Latest: {data.review.mode === "include" ? "Included" : "Excluded"}{" "}
            by {reviewActor(data.review.actor)} ·{" "}
            {timestamp(data.review.savedAt)} CT
          </p>
        )}
        {!data.history.length ? (
          <p className={styles.muted}>
            No review saved yet. Excluded by default.
          </p>
        ) : (
          <ol>
            {[...data.history]
              .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
              .map((event) => (
                <li key={event.id}>
                  <div>
                    <strong>
                      {event.mode === "include"
                        ? "Included"
                        : event.mode === "exclude"
                          ? "Excluded"
                          : "Reopened"}
                    </strong>
                    <time dateTime={event.savedAt}>
                      {timestamp(event.savedAt)} CT
                    </time>
                  </div>
                  <p>{event.reason}</p>
                  <small>{reviewActor(event.actor)}</small>
                </li>
              ))}
          </ol>
        )}
      </section>
    </>
  );
}

export function WorkbookOrderReview({
  orderId,
  onBack,
  onSaved,
}: {
  orderId: string;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<WorkbookOrderReviewData | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [savedRevision, setSavedRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    heading.current?.focus({ preventScroll: true });
    setData(null);
    setSuccess("");
  }, [orderId]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    getWorkbookOrderReview(orderId, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) {
          setData(body);
          setLoading(false);
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load this order.",
          );
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [orderId, retry]);
  return (
    <section className={styles.page} aria-label="Review workbook order">
      <button className={styles.back} disabled={saving} onClick={onBack}>
        ← Back to Unclassified
      </button>
      <h1 ref={heading} tabIndex={-1}>
        Review order
      </h1>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {error && (
        <p className={styles.warning} role="alert">
          {error}{" "}
          <button
            className={styles.textButton}
            onClick={() => setRetry((n) => n + 1)}
          >
            Reload
          </button>
        </p>
      )}
      {!data ? (
        loading && (
          <div className={styles.loading}>
            <Skeleton width="60%" height={70} />
            <Skeleton width="100%" height={300} />
          </div>
        )
      ) : (
        <Decision
          key={`${orderId}:${savedRevision}`}
          data={data}
          loading={loading}
          onSaving={setSaving}
          onReload={() => setRetry((n) => n + 1)}
          onSaved={() => {
            setSuccess(
              "Decision saved. Sales and the review flag are updated.",
            );
            setData(null);
            setSavedRevision((n) => n + 1);
            setRetry((n) => n + 1);
            onSaved();
          }}
        />
      )}
    </section>
  );
}
