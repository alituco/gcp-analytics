import { useEffect, useRef, useState } from "react";
import { channelApi } from "./channelApi";
import {
  CHANNEL_LABELS,
  channelLabel,
  type ChannelAccount,
  type ChannelAssignment,
  type ChannelAuditEvent,
  type ChannelPreview,
} from "./channelMapping";
import {
  customerMappingApi,
  CustomerMappingError,
  type CustomerListResponse,
  type CustomerOrdersResponse,
  type CustomerOrderMode,
  type CustomerOrderReviewData,
  type MappedCustomer,
} from "./customerMappingApi";
import {
  customerAssignment,
  customerOrderImpact,
  newCompanyAssignment,
} from "./customerMappingPresentation";
import { reviewActor } from "./workbookReviewPresentation";
import { formatDate, formatMoney } from "./utils";
import type { BusinessChannel } from "./types";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./Customers.module.css";

const categories = Object.entries(CHANNEL_LABELS).filter(
  ([value]) => value !== "unclassified",
);
const money = (value: number | null, currency?: string | null) =>
  value === null ? "Unavailable" : formatMoney(value, currency ?? "USD");
const shortId = (id: string) => id.split("/").at(-1) ?? id;
const savedTime = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Chicago",
  }).format(new Date(value));

function Assignment({
  customer,
  accounts,
  onCancel,
  onSaved,
  onNewCompany,
  preferredAccountId,
}: {
  customer?: MappedCustomer;
  accounts: ChannelAccount[];
  onCancel: () => void;
  onSaved: (companyName?: string) => void;
  onNewCompany?: () => void;
  preferredAccountId?: string;
}) {
  const [kind, setKind] = useState<"company" | "channel">(
    customer?.mapping?.channel && !customer.mapping.accountId
      ? "channel"
      : "company",
  );
  const [accountId, setAccountId] = useState(
    customer?.mapping?.accountId ?? "",
  );
  useEffect(() => {
    if (preferredAccountId) {
      setAccountId(preferredAccountId);
      setKind("company");
      setPreview(null);
    }
  }, [preferredAccountId]);
  const [channel, setChannel] = useState<BusinessChannel | "">(
    customer?.mapping?.channel ?? "",
  );
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(
    customer?.mapping?.requireReview ?? false,
  );
  const [preview, setPreview] = useState<{
    key: string;
    value: ChannelPreview;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedAccount =
    accounts.find((account) => account.id === accountId) ?? null;
  const assignment: ChannelAssignment = customer
    ? customerAssignment(
        customer,
        kind === "company" ? selectedAccount : null,
        channel,
        review,
        reason,
      )
    : newCompanyAssignment(name, channel as BusinessChannel, reason);
  const key = JSON.stringify(assignment);
  const currentPreview = preview?.key === key ? preview.value : null;
  const valid =
    reason.trim().length >= 3 &&
    reason.trim().length <= 500 &&
    (customer
      ? kind === "company"
        ? !!selectedAccount
        : !!channel
      : name.trim().length > 0 && !!channel);
  const run = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      if (currentPreview) {
        await channelApi.save(assignment, currentPreview);
        onSaved(customer ? undefined : name.trim());
      } else {
        const value = await channelApi.preview(assignment);
        setPreview({ key, value });
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to save this mapping.",
      );
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.mapping}
      aria-label={customer ? "Link customer" : "Create company"}
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <div className={styles.sectionHeading}>
        <h3>{customer ? "Link to company" : "New company"}</h3>
        <button
          className={styles.link}
          type="button"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      <fieldset disabled={busy} className={styles.fields}>
        {!customer && (
          <label>
            Company name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={150}
              placeholder="e.g. Brown’s Ice Cream"
              required
            />
          </label>
        )}
        {customer && (
          <label>
            Link to
            <select
              aria-label="Link to"
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as "company" | "channel")
              }
            >
              <option value="company">Company</option>
              <option value="channel">Channel directly</option>
            </select>
          </label>
        )}
        {customer && kind === "company" ? (
          <label>
            Company
            <select
              aria-label="Company"
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              required
            >
              <option value="">Choose company</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {channelLabel(account.channel)}
                </option>
              ))}
            </select>
            {onNewCompany && (
              <button
                type="button"
                className={styles.link}
                onClick={onNewCompany}
              >
                + Create company
              </button>
            )}
          </label>
        ) : (
          <label>
            Channel
            <select
              aria-label="Channel"
              value={channel}
              onChange={(event) =>
                setChannel(event.target.value as BusinessChannel)
              }
              required
            >
              <option value="">Choose channel</option>
              {categories.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={styles.wide}>
          Reason
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            minLength={3}
            maxLength={500}
            placeholder="e.g. Confirmed company for this customer"
            required
          />
        </label>
        {customer?.mapping?.requireReview && (
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={review}
              onChange={(event) => setReview(event.target.checked)}
            />
            Review each order
          </label>
        )}
      </fieldset>
      {customer && (
        <p className={styles.muted}>
          {kind === "company" && selectedAccount?.requireReview
            ? "This company requires individual order review."
            : review
              ? "This customer requires individual order review."
              : "Existing and future orders follow this mapping."}{" "}
          Saved order exclusions and historical workbook flags stay in place.
        </p>
      )}
      {currentPreview && (
        <section className={styles.preview} aria-label="Mapping preview">
          <h4>{customer ? "Before you save" : "Company ready to create"}</h4>
          <p>
            {currentPreview.affectedOrders} existing orders affected ·{" "}
            {currentPreview.preservedOverrides} order mappings preserved
          </p>
          {currentPreview.moves.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>From</th>
                  <th>To</th>
                  <th>Orders</th>
                  <th>Merchandise</th>
                </tr>
              </thead>
              <tbody>
                {currentPreview.moves.map((move, index) => (
                  <tr key={index}>
                    <td>{channelLabel(move.from)}</td>
                    <td>{channelLabel(move.to)}</td>
                    <td>{move.orders}</td>
                    <td>{money(move.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className={styles.muted}>
            Sales recalculate using the selected channel’s pricing rules.
          </p>
        </section>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <span>
          {!customer
            ? "Creates a company in this dashboard."
            : "Only this customer’s mapping changes."}
        </span>
        <button
          className={styles.primary}
          type="submit"
          disabled={!valid || busy}
        >
          {busy
            ? "Working…"
            : currentPreview
              ? customer
                ? "Save mapping"
                : "Create company"
              : "Preview changes"}
        </button>
      </div>
    </form>
  );
}

function CustomerOrderReview({
  orderId,
  initialMode,
  onBack,
  onSaved,
}: {
  orderId: string;
  initialMode: CustomerOrderMode;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<CustomerOrderReviewData | null>(null);
  const [mode, setMode] = useState<CustomerOrderMode>(initialMode);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    customerMappingApi
      .review(orderId, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) {
          setData(body);
          setLoading(false);
          setConflict(false);
          setError("");
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(
            caught instanceof Error ? caught.message : "Unable to load order.",
          );
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [orderId, retry]);
  if (!data)
    return (
      <section>
        <button className={styles.back} onClick={onBack}>
          ← Back to customer
        </button>
        {error ? (
          <p className={styles.error} role="alert">
            {error}{" "}
            <button
              className={styles.link}
              onClick={() => setRetry((value) => value + 1)}
            >
              Reload
            </button>
          </p>
        ) : (
          <Skeleton width="100%" height={240} />
        )}
      </section>
    );
  const { order } = data;
  const ready =
    !loading &&
    !saving &&
    !conflict &&
    reason.trim().length >= 3 &&
    reason.trim().length <= 500 &&
    !(mode === "default" && data.mode === "default") &&
    (mode !== "include" || data.canInclude);
  const change = mode !== data.mode;
  return (
    <section
      className={styles.orderReview}
      aria-label={`Review ${order.number}`}
    >
      <button className={styles.back} disabled={saving} onClick={onBack}>
        ← Back to customer
      </button>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{order.number}</h2>
          <p>
            {order.customer} · {channelLabel(order.channel)} ·{" "}
            {formatDate(order.date)}
          </p>
        </div>
        <a href={order.shopifyUrl} target="_blank" rel="noreferrer">
          Open in Shopify ↗
        </a>
      </div>
      <div className={styles.counted}>
        <span>Currently counted</span>
        <strong>{money(order.currentSales, order.currency)}</strong>
        <small>
          {data.state === "included" ? "Included" : "Excluded"}
          {data.mode === "default" ? " · default" : " · saved override"}
        </small>
      </div>
      <div className={styles.reviewColumns}>
        <section className={styles.receipt} aria-label="Order receipt">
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
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            setSaving(true);
            setError("");
            try {
              await customerMappingApi.saveReview(data, mode, reason);
              onSaved();
            } catch (caught) {
              setError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to save decision.",
              );
              setConflict(
                caught instanceof CustomerMappingError && caught.status === 409,
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <h3>Count this order?</h3>
          <fieldset
            disabled={loading || saving || conflict}
            className={styles.choices}
          >
            {(["include", "exclude", "default"] as const).map((option) => (
              <label key={option} data-selected={mode === option}>
                <input
                  type="radio"
                  name="customer-order-decision"
                  checked={mode === option}
                  onChange={() => setMode(option)}
                  disabled={option === "include" && !data.canInclude}
                />
                <span>
                  <strong>
                    {option === "include"
                      ? "Include"
                      : option === "exclude"
                        ? "Exclude"
                        : "Use default"}
                  </strong>
                  <small>
                    {option === "include"
                      ? "Count this order in its assigned channel"
                      : option === "exclude"
                        ? "$0 counted · keep this exception"
                        : data.defaultReason === "workbook_exclusion"
                          ? "Excluded by the historical workbook flag"
                          : "Automatically count this customer’s orders"}
                  </small>
                </span>
                {option === data.mode && <em>Current</em>}
              </label>
            ))}
          </fieldset>
          {!data.canInclude && (
            <p className={styles.error}>
              Complete financial history is required before including this
              order.
            </p>
          )}
          <section className={styles.preview} aria-label="Order impact preview">
            <h4>{change ? "Preview before saving" : "Current impact"}</h4>
            <p>This order’s contribution to {channelLabel(order.channel)}</p>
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
                  const impact = customerOrderImpact(period, mode);
                  return (
                    <tr key={period.key}>
                      <td>
                        FY{period.year} P{period.number}
                        <small>
                          {impact.delta === null
                            ? "Unknown change"
                            : `${impact.delta > 0 ? "+" : ""}${money(impact.delta, order.currency)}`}
                          {impact.orderDelta !== 0
                            ? ` · ${impact.orderDelta > 0 ? "+" : ""}${impact.orderDelta} order${Math.abs(impact.orderDelta) === 1 ? "" : "s"}`
                            : ""}
                        </small>
                      </td>
                      <td>{money(period.current, order.currency)}</td>
                      <td>{money(impact.sales, order.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className={styles.muted}>
              Changes apply to this order only, including its returns. The
              customer mapping stays the same.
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
              placeholder="Why include or exclude this order?"
            />
          </label>
          {error && (
            <p className={styles.error} role="alert">
              {error}{" "}
              {conflict && (
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => setRetry((value) => value + 1)}
                >
                  Reload order
                </button>
              )}
            </p>
          )}
          <div className={styles.actions}>
            <span>Nothing changes until you save.</span>
            <button className={styles.primary} disabled={!ready} type="submit">
              {saving ? "Saving…" : "Save decision"}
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
                <strong>
                  {event.mode === "default"
                    ? "Returned to default"
                    : event.mode === "include"
                      ? "Included"
                      : "Excluded"}
                </strong>
                <span>{event.reason}</span>
                <small>
                  {reviewActor(event.actor)} · {savedTime(event.savedAt)} CT
                </small>
              </div>
            ))
        ) : (
          <p>No saved decisions. Default applies.</p>
        )}
      </details>
    </section>
  );
}

function CustomerDetail({
  customer,
  accounts,
  onBack,
  onChanged,
  preferredCompany,
}: {
  customer: MappedCustomer;
  accounts: ChannelAccount[];
  onBack: () => void;
  onChanged: () => void;
  preferredCompany?: ChannelAccount | null;
}) {
  const [data, setData] = useState<CustomerOrdersResponse | null>(null);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(
    !customer.mapping || !!preferredCompany,
  );
  const [preferredConsumed, setPreferredConsumed] = useState(false);
  const [creatingCompany, setCreatingCompany] = useState(false);
  const [createdCompanyName, setCreatedCompanyName] = useState<string>();
  const [review, setReview] = useState<{
    orderId: string;
    mode: CustomerOrderMode;
  } | null>(null);
  const [history, setHistory] = useState<ChannelAuditEvent[] | null>(null);
  const [success, setSuccess] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    customerMappingApi
      .orders(customer.id, page, controller.signal)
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
  }, [customer.id, page, refresh]);
  const current = data?.customer ?? customer;
  const changed = () => {
    setRefresh((value) => value + 1);
    setHistory(null);
    onChanged();
  };
  if (review)
    return (
      <CustomerOrderReview
        orderId={review.orderId}
        initialMode={review.mode}
        onBack={() => setReview(null)}
        onSaved={() => {
          setReview(null);
          setSuccess("Order decision saved.");
          changed();
        }}
      />
    );
  return (
    <section className={styles.detail} aria-label="Customer details">
      <button className={styles.back} onClick={onBack}>
        ← All customers
      </button>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{current.name || "Unnamed customer"}</h2>
          <p>{current.email || current.company || "Shopify customer"}</p>
          <small>Customer ID {shortId(current.id)}</small>
        </div>
        <button
          className={styles.secondary}
          onClick={() => {
            setCreatingCompany(false);
            setEditing((value) => !value);
          }}
        >
          {current.mapping ? "Edit mapping" : "Link to company"}
        </button>
      </div>
      <div className={styles.mappingSummary}>
        <div>
          <span>Company</span>
          <strong>{current.accountName ?? "Not linked"}</strong>
        </div>
        <div>
          <span>Channel</span>
          <strong>
            {current.channel ? channelLabel(current.channel) : "Not mapped"}
          </strong>
        </div>
        <div>
          <span>Captured orders</span>
          <strong>{current.orderCount.toLocaleString()}</strong>
        </div>
      </div>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {editing && (
        <>
          {creatingCompany && (
            <Assignment
              accounts={accounts}
              onCancel={() => setCreatingCompany(false)}
              onSaved={(name) => {
                setCreatedCompanyName(name);
                setCreatingCompany(false);
                setSuccess("Company created. Save the customer link below.");
                onChanged();
              }}
            />
          )}
          <div hidden={creatingCompany}>
            <Assignment
              key={`${current.id}:${current.accountId}:${current.channel}:${current.mapping?.requireReview}`}
              customer={current}
              accounts={accounts}
              onNewCompany={() => setCreatingCompany(true)}
              preferredAccountId={
                accounts.find((account) => account.name === createdCompanyName)
                  ?.id ?? (preferredConsumed ? undefined : preferredCompany?.id)
              }
              onCancel={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                setCreatedCompanyName(undefined);
                setPreferredConsumed(true);
                setSuccess("Customer mapping saved.");
                changed();
              }}
            />
          </div>
        </>
      )}
      <div className={styles.sectionHeading}>
        <h3>Orders</h3>
        <span>All captured dates</span>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}{" "}
          <button
            className={styles.link}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Retry
          </button>
        </p>
      ) : !data ? (
        <Skeleton width="100%" height={200} />
      ) : (
        <>
          <div className={styles.orderTable}>
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Channel</th>
                  <th>If included</th>
                  <th>Counted</th>
                  <th>Status</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <a
                        href={order.shopifyUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {order.number} ↗
                      </a>
                      <small>{formatDate(order.date)}</small>
                    </td>
                    <td>{channelLabel(order.channel)}</td>
                    <td>{money(order.recordedSales, order.currency)}</td>
                    <td className={styles.amount}>
                      {money(order.countedSales, order.currency)}
                    </td>
                    <td>
                      <span
                        className={
                          order.state === "included"
                            ? styles.included
                            : styles.excluded
                        }
                      >
                        {order.state === "included"
                          ? "Included"
                          : order.state === "pending"
                            ? "Needs review"
                            : "Excluded"}
                      </span>
                      <small>
                        {order.reviewSource === "workbook"
                          ? "Workbook flag"
                          : order.reviewSource === "order"
                            ? "Order override"
                            : "Automatic"}
                      </small>
                      {order.savedAt && (
                        <small>
                          {order.actor
                            ? reviewActor(order.actor)
                            : "Administrator"}{" "}
                          · {formatDate(order.savedAt.slice(0, 10))}
                        </small>
                      )}
                    </td>
                    <td>
                      <div className={styles.orderActions}>
                        <button
                          className={styles.link}
                          onClick={() =>
                            setReview({ orderId: order.id, mode: "include" })
                          }
                        >
                          Include
                        </button>
                        <button
                          className={styles.link}
                          onClick={() =>
                            setReview({ orderId: order.id, mode: "exclude" })
                          }
                        >
                          Exclude
                        </button>
                        <button
                          className={styles.link}
                          aria-label={`Review ${order.number}`}
                          onClick={() =>
                            setReview({
                              orderId: order.id,
                              mode:
                                order.reviewSource === "order"
                                  ? order.state === "included"
                                    ? "include"
                                    : "exclude"
                                  : "default",
                            })
                          }
                        >
                          Details
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.orders.length && (
            <p className={styles.empty}>
              No captured orders for this customer.
            </p>
          )}
          <Pagination
            page={page}
            total={data.total}
            hasMore={data.hasMore}
            onPage={setPage}
          />
        </>
      )}
      <details
        className={styles.history}
        onToggle={async (event) => {
          if (event.currentTarget.open && history === null) {
            try {
              const result = await channelApi.audit();
              setHistory(
                result.events.filter(
                  (item) =>
                    item.after?.customerId === current.id ||
                    item.before?.customerId === current.id,
                ),
              );
            } catch (caught) {
              setError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to load mapping history.",
              );
            }
          }
        }}
      >
        <summary>Mapping history</summary>
        {history === null ? (
          <p>Loading…</p>
        ) : history.length ? (
          history.map((item) => (
            <div key={item.id}>
              <strong>
                {item.action === "customer"
                  ? "Customer mapping updated"
                  : item.action}
              </strong>
              <span>{item.reason}</span>
              <small>
                {item.actor} · {savedTime(item.createdAt)} CT
              </small>
            </div>
          ))
        ) : (
          <p>No recent saved mapping changes.</p>
        )}
      </details>
    </section>
  );
}

function Pagination({
  page,
  total,
  hasMore,
  onPage,
}: {
  page: number;
  total: number;
  hasMore: boolean;
  onPage: (page: number) => void;
}) {
  return (
    <div className={styles.pagination}>
      <span>
        {total.toLocaleString()} total · Page {page}
      </span>
      <div>
        <button
          className={styles.secondary}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          Previous
        </button>
        <button
          className={styles.secondary}
          disabled={!hasMore}
          onClick={() => onPage(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function Customers({
  onChanged,
  preferredCompany,
  onClearCompany,
  initialSearch,
  autoOpenCustomer = false,
}: {
  onChanged: () => void;
  preferredCompany?: ChannelAccount | null;
  onClearCompany?: () => void;
  initialSearch?: string;
  autoOpenCustomer?: boolean;
}) {
  const [data, setData] = useState<CustomerListResponse | null>(null);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [selected, setSelected] = useState<MappedCustomer | null>(null);
  const [query, setQuery] = useState(initialSearch ?? "");
  const [search, setSearch] = useState(initialSearch ?? "");
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<"unmapped" | "mapped" | "all">(
    "unmapped",
  );
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const autoOpened = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    Promise.all([
      customerMappingApi.customers(search, page, controller.signal, filter),
      channelApi.accounts(controller.signal),
    ])
      .then(([customers, companies]) => {
        if (!controller.signal.aborted) {
          setData(customers);
          setAccounts(companies.accounts);
          if (
            autoOpenCustomer &&
            !autoOpened.current &&
            customers.customers.length === 1
          ) {
            setSelected(customers.customers[0]);
            autoOpened.current = true;
          }
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load customers.",
          );
      });
    return () => controller.abort();
  }, [search, page, refresh, filter, autoOpenCustomer]);
  const changed = () => {
    setRefresh((value) => value + 1);
    onChanged();
  };
  return (
    <section className={styles.page} aria-label="Customer mapping">
      <div className={styles.sectionHeading}>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            Customers
          </h2>
          <p>Link a customer once. Review individual orders when needed.</p>
        </div>
      </div>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {preferredCompany && (
        <div className={styles.linkingCompany} role="status">
          <span>
            Linking customers to <strong>{preferredCompany.name}</strong> ·{" "}
            {channelLabel(preferredCompany.channel)}
          </span>
          <button
            type="button"
            className={styles.link}
            onClick={onClearCompany}
          >
            Clear
          </button>
        </div>
      )}
      {selected ? (
        <CustomerDetail
          key={selected.id}
          customer={selected}
          accounts={accounts}
          onBack={() => setSelected(null)}
          onChanged={changed}
          preferredCompany={preferredCompany}
        />
      ) : (
        <>
          <div
            className={styles.filters}
            role="group"
            aria-label="Customer filter"
          >
            {(["unmapped", "mapped", "all"] as const).map((value) => (
              <button
                key={value}
                className={styles.secondary}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  setPage(1);
                  setQuery("");
                  setSearch("");
                }}
              >
                {value === "unmapped"
                  ? "Unmapped"
                  : value === "mapped"
                    ? "Mapped"
                    : "All customers"}
              </button>
            ))}
          </div>
          <form
            className={styles.search}
            onSubmit={(event) => {
              event.preventDefault();
              setPage(1);
              setSearch(query.trim());
            }}
          >
            <label htmlFor="shopify-customer-search">
              Name, email, customer ID or order number
            </label>
            <div>
              <input
                id="shopify-customer-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search customers or an order, e.g. #44596"
              />
              <button className={styles.primary}>Search</button>
              {search && (
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    setQuery("");
                    setSearch("");
                    setPage(1);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </form>
          <p className={styles.muted}>
            {search
              ? "Search results · all captured customers"
              : filter === "unmapped"
                ? "Customers ready to link"
                : filter === "mapped"
                  ? "Mapped customers"
                  : "All captured customers"}
          </p>
          {error ? (
            <p role="alert" className={styles.error}>
              {error}{" "}
              <button
                className={styles.link}
                onClick={() => setRefresh((value) => value + 1)}
              >
                Retry
              </button>
            </p>
          ) : !data ? (
            <Skeleton width="100%" height={260} />
          ) : (
            <>
              <div className={styles.customerTable}>
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Shopify ID</th>
                      <th>Company</th>
                      <th>Channel</th>
                      <th>Orders</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td>
                          <strong>{customer.name || "Unnamed customer"}</strong>
                          <small>
                            {customer.email ?? customer.company ?? ""}
                          </small>
                        </td>
                        <td>{shortId(customer.id)}</td>
                        <td>{customer.accountName ?? "—"}</td>
                        <td>
                          {customer.channel
                            ? channelLabel(customer.channel)
                            : "Not mapped"}
                          {customer.requireReview && (
                            <small>Review required</small>
                          )}
                        </td>
                        <td>{customer.orderCount.toLocaleString()}</td>
                        <td>
                          <button
                            className={styles.link}
                            onClick={() => {
                              setSelected(customer);
                              setSuccess("");
                            }}
                          >
                            {customer.mapping
                              ? "View customer →"
                              : "Link to company →"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!data.customers.length && (
                <p className={styles.empty}>
                  No customers found. Search by name, email, customer ID or
                  order number.
                </p>
              )}
              <Pagination
                page={page}
                total={data.total}
                hasMore={data.hasMore}
                onPage={setPage}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
