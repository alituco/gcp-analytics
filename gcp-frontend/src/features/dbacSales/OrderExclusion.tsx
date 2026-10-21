import { useEffect, useState } from "react";
import { CustomerMappingError } from "./customerMappingApi";
import {
  excludeAndReviewOrder,
  restoreAndReopenOrder,
  getCustomerOrderRouting,
  type CustomerOrderRoutingData,
} from "./customerOrderRoutingApi";
import type { OngoingOrderReviewData } from "./ongoingReviewApi";
import { channelLabel } from "./channelMapping";
import { formatMoney } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./OngoingReview.module.css";

export function OrderExclusion({
  review,
  action = "exclude",
  onCancel,
  onReload,
  onSaving,
  onSaved,
}: {
  review: OngoingOrderReviewData;
  action?: "exclude" | "restore";
  onCancel: () => void;
  onReload: () => void;
  onSaving: (value: boolean) => void;
  onSaved: () => void;
}) {
  const [preview, setPreview] = useState<CustomerOrderRoutingData | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getCustomerOrderRouting(review.order.id, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPreview(data);
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to preview exclusion.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [review.order.id]);
  const restoring = action === "restore";
  const wrongState =
    !!preview &&
    (restoring ? preview.state !== "excluded" : preview.state === "excluded");
  const scenario = restoring
    ? preview?.routing.scenarios.restore
    : preview?.routing.scenarios.exclude;
  const cannotRestore =
    !!preview && restoring && (!preview.canInclude || !scenario?.included);
  const ready =
    !!preview &&
    !!scenario &&
    !loading &&
    !saving &&
    !conflict &&
    !wrongState &&
    !cannotRestore &&
    reason.trim().length >= 3 &&
    reason.trim().length <= 500;
  const money = (value: number | null) =>
    value === null ? "Unavailable" : formatMoney(value, review.order.currency);
  return (
    <form
      className={styles.assignment}
      aria-label={restoring ? "Undo order exclusion" : "Exclude this order"}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!ready || !preview) return;
        setSaving(true);
        onSaving(true);
        setError("");
        try {
          await (restoring ? restoreAndReopenOrder : excludeAndReviewOrder)(
            preview,
            review,
            reason,
          );
          onSaved();
        } catch (caught) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to change this order’s inclusion.",
          );
          setConflict(
            caught instanceof CustomerMappingError && caught.status === 409,
          );
        } finally {
          setSaving(false);
          onSaving(false);
        }
      }}
    >
      <h4>
        {restoring ? "Undo exclusion for" : "Exclude"} {review.order.number}
      </h4>
      <p className={styles.caption}>
        {restoring
          ? "This order and its returns will count in sales again, in the channel shown below. Its flag will return to Needs review."
          : "This order and its returns will not count in sales. The flag will be marked reviewed."}{" "}
        The customer’s mapping and other orders stay the same.
      </p>
      {loading && <Skeleton width="100%" height={120} />}
      {wrongState && (
        <p className={styles.caption}>
          {restoring
            ? "This order is no longer excluded."
            : "This order is already excluded from sales."}{" "}
          Reload it to see its current status.
        </p>
      )}
      {preview && scenario && !wrongState && (
        <section
          className={styles.preview}
          aria-label={
            restoring ? "Exclusion reversal preview" : "Order exclusion preview"
          }
        >
          <strong>Preview before saving</strong>
          {scenario.impacts.map((period) => (
            <div key={period.key} className={styles.exclusionPeriod}>
              <p>
                FY{period.year} · P{period.number} ·{" "}
                {channelLabel(scenario.channel)}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Counted</th>
                    <th>Now</th>
                    <th>{restoring ? "After undo" : "After exclusion"}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Sales</td>
                    <td>{money(period.totalBefore)}</td>
                    <td>{money(period.totalAfter)}</td>
                  </tr>
                  <tr>
                    <td>Orders</td>
                    <td>
                      {period.channels.reduce(
                        (sum, row) => sum + row.beforeOrders,
                        0,
                      )}
                    </td>
                    <td>
                      {period.channels.reduce(
                        (sum, row) => sum + row.afterOrders,
                        0,
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
          <p>Nothing changes until you save.</p>
        </section>
      )}
      <label className={styles.field}>
        {restoring ? "Reason for undoing exclusion" : "Reason for excluding"}
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          minLength={3}
          maxLength={500}
          required
          disabled={
            loading || saving || conflict || wrongState || cannotRestore
          }
          placeholder={
            restoring
              ? "Why should this order count again?"
              : "For example, test order — no actual sale"
          }
        />
      </label>
      {error && (
        <p role="alert" className={styles.warning}>
          {error}
        </p>
      )}
      {cannotRestore && (
        <p className={styles.warning}>
          Complete financial history and an included sales preview are required
          before restoring this order.
        </p>
      )}
      {(conflict || wrongState || (!loading && !preview)) && (
        <button
          type="button"
          className={styles.textButton}
          onClick={onReload}
          disabled={saving}
        >
          Reload order
        </button>
      )}
      <button type="submit" className={styles.primary} disabled={!ready}>
        {saving
          ? "Saving…"
          : restoring
            ? "Undo exclusion and reopen flag"
            : "Exclude order and mark reviewed"}
      </button>
      <button
        type="button"
        className={styles.textButton}
        onClick={onCancel}
        disabled={saving}
      >
        Cancel
      </button>
    </form>
  );
}
