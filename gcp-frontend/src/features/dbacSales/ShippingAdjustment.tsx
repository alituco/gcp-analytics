import { useEffect, useState } from "react";
import { CustomerMappingError } from "./customerMappingApi";
import { channelLabel } from "./channelMapping";
import {
  getShippingReview,
  previewShippingChange,
  saveShippingChange,
  shippingRequest,
  shippingAmount,
  type ShippingInput,
  type ShippingPreview,
  type ShippingReview,
} from "./shippingApi";
import { reviewActor } from "./workbookReviewPresentation";
import { formatDate, formatMoney } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./Customers.module.css";

const money = (value: number | null, currency: string | null) =>
  value === null ? "Unavailable" : formatMoney(value, currency ?? "USD");
const initialInput: ShippingInput = {
  mode: "default",
  amount: "",
  reason: "",
  source: "",
};
const savedTime = (date: string) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Chicago",
  }).format(new Date(date));

export function ShippingAdjustment({
  orderId,
  onBack,
  onSaved,
}: {
  orderId: string;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<ShippingReview | null>(null);
  const [input, setInput] = useState<ShippingInput>(initialInput);
  const [preview, setPreview] = useState<{
    key: string;
    value: ShippingPreview;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getShippingReview(orderId, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        setData(body);
        setInput({
          mode: body.shipping.mode,
          amount: body.shipping.initialAmount?.toFixed(2) ?? "",
          reason: "",
          source: body.shipping.decision?.source ?? "",
        });
        setPreview(null);
        setError("");
        setConflict(false);
        setLoading(false);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load shipping.",
          );
          setLoading(false);
        }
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
          ← Back to order lookup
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
  const { order, shipping } = data;
  const key = JSON.stringify(shippingRequest(data, input));
  const currentPreview = preview?.key === key ? preview.value : null;
  const validAmount = shippingAmount(input.amount) !== null;
  const changed =
    shipping.stale ||
    input.mode !== shipping.mode ||
    (input.mode === "manual" &&
      (Number(input.amount) !== shipping.initialAmount ||
        input.source.trim() !== (shipping.decision?.source ?? "").trim()));
  const ready =
    data.canAdjust &&
    changed &&
    !loading &&
    !busy &&
    !conflict &&
    input.reason.trim().length >= 3 &&
    input.reason.trim().length <= 500 &&
    (input.mode === "default" || validAmount);
  return (
    <section>
      <button className={styles.back} disabled={busy} onClick={onBack}>
        ← Back to order lookup
      </button>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{order.number} · Shipping</h2>
          <p>
            {order.customer} · {formatDate(order.date)}
          </p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      <div className={styles.reviewColumns}>
        <section className={styles.receipt} aria-label="Current shipping">
          <h3>Current shipping</h3>
          <dl>
            <div>
              <dt>Original Shopify charge</dt>
              <dd>{money(shipping.originalInitial, order.currency)}</dd>
            </div>
            <div>
              <dt>Charge used in reporting</dt>
              <dd>{money(shipping.initialAmount, order.currency)}</dd>
            </div>
            <div>
              <dt>Later Shopify refunds & changes</dt>
              <dd>{money(shipping.laterChanges, order.currency)}</dd>
            </div>
            <div>
              <dt>Net shipping after those changes</dt>
              <dd>{money(shipping.reportedNet, order.currency)}</dd>
            </div>
            <div>
              <dt>Shipping counted in sales</dt>
              <dd>{money(shipping.countedNet, order.currency)}</dd>
            </div>
          </dl>
          <p className={styles.muted}>
            Amounts exclude tax. Shopify’s original data stays available.
          </p>
          {!data.included && (
            <p className={styles.error}>
              This order is excluded from sales. A shipping change will not
              include it.
            </p>
          )}
          {shipping.stale && (
            <p className={styles.error}>
              Shopify’s original shipping changed since the saved correction.
              Review the new amounts before saving.
            </p>
          )}
        </section>
        <form
          className={styles.orderDecision}
          aria-label="Adjust shipping"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            setBusy(true);
            setError("");
            try {
              if (currentPreview) {
                await saveShippingChange(data, input, currentPreview);
                onSaved();
              } else
                setPreview({
                  key,
                  value: await previewShippingChange(data, input),
                });
            } catch (caught) {
              setError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to update shipping.",
              );
              setConflict(
                caught instanceof CustomerMappingError && caught.status === 409,
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <h3>Adjust shipping</h3>
          <fieldset
            disabled={loading || busy || conflict || !data.canAdjust}
            className={styles.choices}
          >
            <label data-selected={input.mode === "default"}>
              <input
                type="radio"
                name="shipping-mode"
                checked={input.mode === "default"}
                onChange={() =>
                  setInput((value) => ({ ...value, mode: "default" }))
                }
              />
              <span>
                <strong>Use Shopify shipping</strong>
                <small>Remove any saved shipping correction.</small>
              </span>
            </label>
            <label data-selected={input.mode === "manual"}>
              <input
                type="radio"
                name="shipping-mode"
                checked={input.mode === "manual"}
                onChange={() =>
                  setInput((value) => ({ ...value, mode: "manual" }))
                }
              />
              <span>
                <strong>Enter shipping charge</strong>
                <small>
                  Set the original charge for this order. Later refunds and
                  changes still apply.
                </small>
              </span>
            </label>
            {input.mode === "manual" && (
              <div className={`${styles.fields} ${styles.shippingFields}`}>
                <label className={styles.wide}>
                  Shipping charge before refunds
                  <input
                    inputMode="decimal"
                    value={input.amount}
                    onChange={(event) =>
                      setInput((value) => ({
                        ...value,
                        amount: event.target.value,
                      }))
                    }
                    placeholder="0.00"
                  />
                  <span className={styles.muted}>
                    Before tax. $0 is allowed. Applied on{" "}
                    {formatDate(shipping.initialDate)}.
                  </span>
                </label>
                <label className={styles.wide}>
                  Invoice or reference (optional)
                  <input
                    value={input.source}
                    maxLength={250}
                    onChange={(event) =>
                      setInput((value) => ({
                        ...value,
                        source: event.target.value,
                      }))
                    }
                    placeholder="For example, invoice number or worksheet row"
                  />
                </label>
              </div>
            )}
            <label className={styles.reason}>
              Reason
              <input
                value={input.reason}
                minLength={3}
                maxLength={500}
                required
                onChange={(event) =>
                  setInput((value) => ({
                    ...value,
                    reason: event.target.value,
                  }))
                }
                placeholder="Why should shipping change?"
              />
            </label>
          </fieldset>
          {!data.canAdjust && (
            <p className={styles.error}>
              Complete order and currency details are needed before shipping can
              be adjusted.
            </p>
          )}
          {currentPreview && (
            <section
              className={styles.preview}
              aria-label="Shipping impact preview"
            >
              <h4>Preview before saving</h4>
              <p>
                Net shipping:{" "}
                {money(
                  currentPreview.shipping.before.reportedNet,
                  order.currency,
                )}{" "}
                →{" "}
                {money(
                  currentPreview.shipping.after.reportedNet,
                  order.currency,
                )}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Period / channel</th>
                    <th>Sales now</th>
                    <th>After save</th>
                  </tr>
                </thead>
                <tbody>
                  {currentPreview.impacts.map((period) => (
                    <tr key={period.key}>
                      <td>
                        FY{period.year} P{period.number}
                        <small>{channelLabel(period.channel)}</small>
                      </td>
                      <td>{money(period.beforeSales, order.currency)}</td>
                      <td>{money(period.afterSales, order.currency)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>This order across all periods</td>
                    <td>
                      {money(currentPreview.sales.before, order.currency)}
                    </td>
                    <td>{money(currentPreview.sales.after, order.currency)}</td>
                  </tr>
                </tfoot>
              </table>
              <p>
                Only this order’s reported shipping changes. Later Shopify
                refunds remain in their original periods.
              </p>
            </section>
          )}
          {error && (
            <p className={styles.error} role="alert">
              {error} {conflict && reload}
            </p>
          )}
          <div className={styles.actions}>
            <span>Nothing changes until you save.</span>
            <button className={styles.primary} type="submit" disabled={!ready}>
              {busy
                ? "Working…"
                : currentPreview
                  ? "Save shipping change"
                  : "Preview shipping change"}
            </button>
          </div>
        </form>
      </div>
      <details className={styles.history}>
        <summary>Shipping history</summary>
        {data.history.length ? (
          data.history.map((event) => (
            <div key={event.id}>
              <strong>
                {event.mode === "default"
                  ? "Restored Shopify shipping"
                  : `Shipping charge set to ${money(event.amount === null ? null : Number(event.amount), order.currency)}`}
              </strong>
              <span>{event.reason}</span>
              {event.source && <span>{event.source}</span>}
              <small>
                {reviewActor(event.actor)} · {savedTime(event.savedAt)} CT
              </small>
            </div>
          ))
        ) : (
          <p>No saved shipping changes.</p>
        )}
        {data.historyHasMore && (
          <p>Showing the most recent shipping changes.</p>
        )}
      </details>
    </section>
  );
}
