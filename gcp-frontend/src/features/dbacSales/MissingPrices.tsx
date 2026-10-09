import { useEffect, useRef, useState } from "react";
import {
  getMissingPrices,
  saveMissingPrice,
  type MissingPriceOrder,
} from "./api";
import type { DbacFilters } from "./types";
import { formatDate, formatMoney, salesQuery } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./MissingPrices.module.css";

function PriceCard({
  order,
  onSaved,
  onSaving,
}: {
  order: MissingPriceOrder;
  onSaved: () => void;
  onSaving: (saving: boolean) => void;
}) {
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState("");
  return (
    <article className={styles.card} aria-label={`Resolve ${order.number}`}>
      <div className={styles.orderHeading}>
        <div>
          <h3>
            {order.number} <span>· {order.customer}</span>
          </h3>
          <p>{formatDate(order.date)} · FH Roasted</p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      {saved !== null ? (
        <p className={styles.success} role="status">
          ✓ Saved {formatMoney(Number(saved), order.currency)} · Sales updated
        </p>
      ) : !order.canResolve ? (
        <p className={styles.error}>
          This order has item changes or returns. Review its prices in Shopify
          first.
        </p>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            setSaving(true);
            onSaving(true);
            try {
              const result = await saveMissingPrice(
                order,
                amount.trim(),
                source.trim(),
              );
              setSaved(result.amount);
              onSaved();
            } catch (e) {
              setError(
                e instanceof Error ? e.message : "Unable to save this price.",
              );
            } finally {
              setSaving(false);
              onSaving(false);
            }
          }}
        >
          <div className={styles.fields}>
            <label>
              Merchandise total ({order.currency ?? "USD"})
              <input
                aria-label={`Merchandise total for ${order.number}`}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                pattern="[0-9]{1,8}(\.[0-9]{1,2})?"
                required
                disabled={saving}
              />
            </label>
            <label>
              Source / reference
              <input
                aria-label={`Source for ${order.number}`}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="Invoice number or order note"
                minLength={3}
                maxLength={500}
                required
                disabled={saving}
              />
            </label>
            <button
              type="submit"
              disabled={
                saving ||
                !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount.trim()) ||
                source.trim().length < 3
              }
            >
              {saving ? "Saving…" : "Save price"}
            </button>
          </div>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </article>
  );
}

export function MissingPrices({
  filters,
  periodLabel,
  onBack,
  onSaved,
}: {
  filters: DbacFilters;
  periodLabel: string;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [orders, setOrders] = useState<MissingPriceOrder[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [resolved, setResolved] = useState(0);
  const [pendingSaves, setPendingSaves] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const key = salesQuery(filters).toString();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    heading.current?.focus({ preventScroll: true });
  }, [key]);
  useEffect(() => {
    const controller = new AbortController();
    setOrders(null);
    setError("");
    setResolved(0);
    getMissingPrices(filters, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setOrders(body.orders);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
    // The key contains all filters; object identity must not restart a review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retry]);
  return (
    <section className={styles.page} aria-label="Missing prices">
      <button className={styles.back} onClick={onBack}>
        ← Back to sales
      </button>
      <div className={styles.title}>
        <h2 ref={heading} tabIndex={-1}>
          Missing prices
        </h2>
        {orders && <span>{orders.length - resolved} left</span>}
      </div>
      <p className={styles.period}>
        {periodLabel} · {formatDate(filters.start)} – {formatDate(filters.end)}
      </p>
      <p className={styles.explanation}>
        Shopify has no product price for these orders. Enter the confirmed
        merchandise total, excluding shipping and tax.
      </p>
      {error ? (
        <p className={styles.error} role="alert">
          {error} <button onClick={() => setRetry((n) => n + 1)}>Reload</button>
        </p>
      ) : !orders ? (
        <Skeleton width="100%" height={180} />
      ) : (
        <>
          {orders.length === resolved && (
            <p className={styles.success} role="status">
              ✓ No missing prices left in this period.
            </p>
          )}
          {orders.map((order) => (
            <PriceCard
              key={`${retry}:${order.id}`}
              order={order}
              onSaving={(saving) =>
                setPendingSaves((n) => n + (saving ? 1 : -1))
              }
              onSaved={() => {
                setResolved((n) => n + 1);
                onSaved();
              }}
            />
          ))}
          {orders.length > 0 && (
            <button
              className={styles.back}
              disabled={pendingSaves > 0}
              onClick={() => setRetry((n) => n + 1)}
            >
              Reload orders
            </button>
          )}
        </>
      )}
    </section>
  );
}
