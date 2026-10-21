import { useEffect, useRef, useState } from "react";
import { channelApi } from "./channelApi";
import {
  channelLabel,
  orderNumberQuery,
  type ChannelOrder,
} from "./channelMapping";
import { CustomerOrderRouting } from "./CustomerOrderRouting";
import { ShippingAdjustment } from "./ShippingAdjustment";
import { formatDate } from "./utils";
import styles from "./Customers.module.css";

export function OrderLookup({ onChanged }: { onChanged: () => void }) {
  const [query, setQuery] = useState("");
  const [orders, setOrders] = useState<ChannelOrder[] | null>(null);
  const [selected, setSelected] = useState<ChannelOrder | null>(null);
  const [view, setView] = useState<"details" | "shipping">("details");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState("");
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const back = () => {
    setSelected(null);
    setView("details");
  };
  const changed = (message: string) => {
    onChanged();
    setOrders(null);
    setSuccess(message);
    setRevision((value) => value + 1);
  };
  return (
    <section className={styles.page} aria-label="Order lookup">
      <div className={styles.sectionHeading}>
        <div>
          <h2>Order lookup</h2>
          <p>Find any captured order, across all dates.</p>
        </div>
      </div>
      {success && (
        <p className={styles.success} role="status">
          {success}
        </p>
      )}
      {selected ? (
        <>
          <div className={styles.filters} aria-label="Order settings">
            <button
              className={styles.secondary}
              aria-pressed={view === "details"}
              onClick={() => setView("details")}
            >
              Order details
            </button>
            <button
              className={styles.secondary}
              aria-pressed={view === "shipping"}
              onClick={() => setView("shipping")}
            >
              Shipping
            </button>
          </div>
          {view === "shipping" ? (
            <ShippingAdjustment
              key={`${selected.orderId}:${revision}`}
              orderId={selected.orderId}
              onBack={back}
              onSaved={() => changed("Shipping updated.")}
            />
          ) : (
            <CustomerOrderRouting
              key={`${selected.orderId}:${revision}`}
              orderId={selected.orderId}
              backLabel="← Back to order lookup"
              onBack={back}
              onSaved={() => changed("Order sales updated.")}
            />
          )}
        </>
      ) : (
        <>
          <form
            className={styles.search}
            onSubmit={async (event) => {
              event.preventDefault();
              request.current?.abort();
              const number = orderNumberQuery(query);
              if (!number || number.length > 25) {
                setOrders(null);
                setError("Enter an order number, for example #43135.");
                setLoading(false);
                return;
              }
              const controller = new AbortController();
              request.current = controller;
              setLoading(true);
              setError("");
              setSuccess("");
              setOrders(null);
              try {
                const result = await channelApi.lookup(
                  number,
                  controller.signal,
                );
                if (controller.signal.aborted) return;
                setOrders(result.orders);
                if (result.orders.length === 1) {
                  setSelected(result.orders[0]);
                  setView("details");
                }
              } catch (caught) {
                if (!controller.signal.aborted)
                  setError(
                    caught instanceof Error
                      ? caught.message
                      : "Unable to find this order.",
                  );
              } finally {
                if (!controller.signal.aborted) setLoading(false);
              }
            }}
          >
            <label htmlFor="shopify-order-lookup">Order number</label>
            <div>
              <input
                id="shopify-order-lookup"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="For example, #43135"
                maxLength={26}
                required
              />
              <button className={styles.primary} type="submit">
                {loading ? "Searching…" : "Find order"}
              </button>
            </div>
          </form>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          {orders?.length === 0 && (
            <p className={styles.empty} role="status">
              No captured order found. Check the order number and try again.
            </p>
          )}
          {!!orders?.length && (
            <div className={styles.orderTable}>
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Channel</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order.orderId}>
                      <td>
                        {order.orderNumber}
                        <small>{formatDate(order.date)}</small>
                      </td>
                      <td>{order.customerName || "Unknown customer"}</td>
                      <td>{channelLabel(order.channel)}</td>
                      <td>
                        <button
                          className={styles.link}
                          onClick={() => {
                            setSelected(order);
                            setView("details");
                            setSuccess("");
                          }}
                        >
                          Open {order.orderNumber}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
