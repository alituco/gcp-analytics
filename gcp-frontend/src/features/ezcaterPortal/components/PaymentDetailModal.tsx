import { Fragment, useEffect, useState } from "react";
import { fetchPaymentDetail } from "../api/ezcaterPortalApi";
import type { PaymentDetail } from "../api/types";
import { amount, timestamp } from "../utils/formatters";
import styles from "./EzcaterOperationsDashboard.module.css";
import { OrderFinancialBreakdown } from "./OrderFinancialBreakdown";

export function PaymentDetailModal({
  accountKey,
  paymentId,
  close,
}: {
  accountKey: string;
  paymentId: string;
  close: () => void;
}) {
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [error, setError] = useState("");
  const [expandedOrder, setExpandedOrder] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPaymentDetail(accountKey, paymentId, controller.signal)
      .then(setDetail)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to load payment.",
          );
      });
    const escape = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", escape);
    return () => {
      controller.abort();
      window.removeEventListener("keydown", escape);
    };
  }, [accountKey, paymentId, close]);

  return (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <section
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="payment-detail-title"
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 id="payment-detail-title">Payment details</h2>
            <p className="mt-1 text-xs text-gray-400">{paymentId}</p>
          </div>
          <button
            className="underline"
            onClick={close}
            aria-label="Close payment details"
          >
            Close
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-4 text-red-300">
            {error}
          </p>
        )}
        {!detail && !error && (
          <p role="status" className="mt-4">
            Loading payment…
          </p>
        )}
        {detail && (
          <>
            <div className={styles.paymentSummary}>
              <div>
                <span>Total payment</span>
                <strong>{amount(detail.payment.amount)}</strong>
              </div>
              <div>
                <span>Order payouts</span>
                <strong>{amount(detail.payment.orderPayoutTotal)}</strong>
              </div>
              <div>
                <span>Advertising</span>
                <strong>{amount(detail.payment.advertisingTotal)}</strong>
              </div>
              <div>
                <span>Orders</span>
                <strong>{detail.payment.orderCount}</strong>
              </div>
            </div>
            <p className="mt-3 text-xs text-gray-400">
              Sent {detail.payment.sentOn} · Covers {detail.payment.startDate} –{" "}
              {detail.payment.endDate} · Updated{" "}
              {timestamp(detail.payment.updatedAt)}
            </p>
            <h2 className="mt-6">Orders</h2>
            <p className="mt-1 text-xs text-gray-400">
              Net earnings are the order’s total due to the store, regardless of
              when paid.
            </p>
            {detail.orders.length === 0 ? (
              <p className="mt-3 text-sm text-gray-400">
                No orders in this payment.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table>
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Store</th>
                      <th className="text-right">Food</th>
                      <th className="text-right">Commission</th>
                      <th className="text-right">Tax</th>
                      <th className="text-right">Transaction fee</th>
                      <th className="text-right">Net earnings</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.orders.map((order) => (
                      <Fragment key={order.orderId}>
                        <tr>
                          <td>
                            <button
                              className="underline"
                              aria-expanded={expandedOrder === order.orderId}
                              onClick={() =>
                                setExpandedOrder(
                                  expandedOrder === order.orderId
                                    ? null
                                    : order.orderId,
                                )
                              }
                            >
                              {order.orderNumber}
                            </button>
                          </td>
                          <td>{order.storeNumber || "—"}</td>
                          <td className="text-right">
                            {amount(order.foodTotal)}
                          </td>
                          <td className="text-right">
                            {amount(order.commission)}
                          </td>
                          <td className="text-right">
                            {amount(order.salesTax)}
                          </td>
                          <td className="text-right">
                            {amount(order.paymentTransactionFee)}
                          </td>
                          <td className="text-right font-semibold">
                            {amount(order.catererTotalDue)}
                          </td>
                        </tr>
                        {expandedOrder === order.orderId && (
                          <tr>
                            <td colSpan={7}>
                              <OrderFinancialBreakdown
                                lines={order.breakdown || []}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {detail.adSpend.length > 0 && (
              <>
                <h2 className="mt-6">Advertising</h2>
                <div className="mt-3 overflow-x-auto">
                  <table>
                    <thead>
                      <tr>
                        <th>Store</th>
                        <th>Type</th>
                        <th>Date</th>
                        <th className="text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.adSpend.map((row) => (
                        <tr key={row.rowIndex}>
                          <td>{row.storeNumber || "—"}</td>
                          <td>{row.chargeType}</td>
                          <td>{row.transactionDate || "—"}</td>
                          <td className="text-right">{amount(row.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
