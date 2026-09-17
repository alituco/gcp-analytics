import { useCallback, useState } from "react";
import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { timestamp, amount } from "../utils/formatters";
import { PaymentDetailModal } from "./PaymentDetailModal";

type Props = Pick<EzcaterDashboardState, "dashboard">;

export function PaymentsTable({ dashboard }: Props) {
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const close = useCallback(() => setPaymentId(null), []);
  return (
    <>
      <section
        className="mt-6 rounded-xl border border-gray-700 p-6"
        aria-labelledby="payments-heading"
      >
        <h2 id="payments-heading" className="text-lg font-semibold">
          Imported staging payments
        </h2>
        {!dashboard ? (
          <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
        ) : dashboard.payments.length === 0 ? (
          <p className="mt-3 text-sm text-gray-400">
            No payments imported into staging PostgreSQL yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-600 text-xs text-gray-400">
                <tr>
                  <th scope="col" className="py-3 pr-4">
                    Payment
                  </th>
                  <th scope="col" className="px-3 py-3">
                    Sent on
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Amount
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Orders
                  </th>
                  <th scope="col" className="py-3 pl-3">
                    Imported / updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {dashboard.payments.map((payment) => (
                  <tr
                    key={payment.paymentId}
                    className="border-b border-gray-800"
                  >
                    <td className="py-3 pr-4">
                      <button
                        className="underline text-left"
                        onClick={() => setPaymentId(payment.paymentId)}
                      >
                        {payment.name || payment.paymentId}
                      </button>
                      <span className="text-xs text-gray-400">
                        {payment.paymentId}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      {payment.sentOn}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                      {amount(payment.amount)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {payment.orderCount}
                    </td>
                    <td className="whitespace-nowrap py-3 pl-3 text-gray-400">
                      {timestamp(payment.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {dashboard && paymentId && (
        <PaymentDetailModal
          accountKey={dashboard.account.key}
          paymentId={paymentId}
          close={close}
        />
      )}
    </>
  );
}
